import { ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, eq, isNull } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { MandateService } from "@common/mandate/mandate.service";
import { effectiveOrgId, hasFullAccess, type AuthenticatedUser } from "@common/auth/types";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { SpendingEntitiesService } from "@modules/organizations/services/spending-entities.service";
import { BudgetsService } from "@modules/treasury/budgets/services/budgets.service";
import {
  AccountStatementService,
  type AccountStatement,
} from "@modules/treasury/reports/services/account-statement.service";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { AcMandatesService } from "@modules/organizations/services/ac-mandates.service";
import { AcAccessService } from "@modules/ac-access/services/ac-access.service";
import { bdeScope, orgScope, ownBooks, type TreasuryScope } from "@modules/treasury/scope";
import {
  SpendingEntityKind,
  type SpendingEntityQueryDto,
} from "@modules/organizations/dto/spending-entity.dto";
import {
  OrgBudgetLinesService,
  type ActualsByEntity,
} from "@modules/treasury/budgets/services/org-budget-lines.service";
import type {
  CreateOrgBudgetLineDto,
  OrgBudgetSummary,
  UpdateOrgBudgetLineDto,
} from "@modules/treasury/budgets/dto/org-budget-line.dto";
import type {
  CreateMyOrgSpendingEntityDto,
  MyOrgEntityBreakdown,
  MyOrgTreasurySummary,
  UpdateMyOrgSpendingEntityDto,
} from "../dto/my-org-treasury.dto";

/** The org identity behind a request, resolved from the session — never the client. */
interface CallerOrg {
  id: string;
  name: string;
  type: "CLUB" | "ASSOCIATION";
}

/**
 * The A&C treasury space: an org reading its OWN money.
 *
 * Every method resolves the target org from the session via `effectiveOrgId`
 * and never accepts an org id from the caller — that single rule is what makes
 * it safe to serve these endpoints without the `treasury` grant. A BDI
 * impersonating an A&C is resolved AS that A&C, so they see exactly what the
 * club sees, which is the point of the impersonation feature.
 *
 * Nothing here computes anything new: it composes `AccountStatementService`
 * (already per-org, since every spending entity rolls up to a `parentOrgId`)
 * with the org's budget allocations. The BDE ledger already knew what each club
 * had; it was simply never shown to them.
 */
@Injectable()
export class MyOrgTreasuryService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly statement: AccountStatementService,
    private readonly budgets: BudgetsService,
    private readonly spendingEntitiesService: SpendingEntitiesService,
    private readonly mandate: MandateService,
    private readonly organizations: OrganizationsService,
    private readonly mandates: AcMandatesService,
    private readonly acAccess: AcAccessService,
    private readonly orgBudgets: OrgBudgetLinesService,
  ) {}

  /**
   * Resolve the caller's bound org AND check they may act on its money.
   *
   * Every method of this service calls this first, which is the whole design:
   * the treasury toggle is checked in the one function they all route through,
   * rather than in a guard. A guard would be invisible to
   * `grant-coverage.spec.ts` and `charter-write-block-coverage.spec.ts`, which
   * parse decorators and would not notice it being deleted.
   *
   * BDI and the bureau full-access tier pass without a toggle: they hold no
   * `ac_access` row at all, and reach this space by impersonating, which is the
   * point of that feature.
   */
  async resolveTreasuryOrg(user: AuthenticatedUser): Promise<CallerOrg> {
    const org = await this.resolveOrg(user);
    if (hasFullAccess(user)) return org;
    if (!(await this.acAccess.canAccessTreasury(user))) {
      throw new ForbiddenException({
        code: "ORG_TREASURY_FORBIDDEN",
        message:
          "Seules les personnes autorisées sur la trésorerie de l'organisation peuvent voir cette page.",
      });
    }
    return org;
  }

  /** Resolve (and validate) the caller's bound org. */
  async resolveOrg(user: AuthenticatedUser): Promise<CallerOrg> {
    const orgId = effectiveOrgId(user);
    if (!orgId) throw new ForbiddenException("Ce compte n'est rattaché à aucune organisation");

    const [row] = await this.db
      .select({ id: organizations.id, name: organizations.name, type: organizations.type })
      .from(organizations)
      .where(and(eq(organizations.id, orgId), isNull(organizations.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException("Organisation introuvable");

    // The UMBRELLA is the BDE itself and has no business using this space — it
    // owns the full treasury module instead.
    if (row.type === "UMBRELLA") {
      throw new ForbiddenException("Le BDE utilise le module trésorerie complet");
    }
    return { id: row.id, name: row.name, type: row.type };
  }

  /**
   * Guard for every view backed by the BDE's ledger. An association banks its
   * own money, so the BDE ledger says nothing true about what it holds. That
   * was never a permission and still is not: an association now reads the same
   * shape from its OWN books instead, through the org ledger routes.
   */
  assertLedgerVisible(org: CallerOrg): void {
    if (ownBooks(org.type)) {
      throw new ForbiddenException(
        "Une association gère ses propres comptes : consulte son grand livre",
      );
    }
  }

  /**
   * The gate for every WRITE into an organization's own ledger.
   *
   * A club is refused, and not as a permission: a club has no accounts of its
   * own to write to. Its money is on the BDE's books, so the way it puts
   * something there is the treasury request queue, which the BDE treasurer
   * reviews. Loosening this would let a club post directly into accounts the
   * BDE is legally answerable for.
   */
  async resolveOwnBooks(
    user: AuthenticatedUser,
  ): Promise<{ org: CallerOrg; books: TreasuryScope }> {
    const org = await this.resolveTreasuryOrg(user);
    if (!ownBooks(org.type)) {
      throw new ForbiddenException({
        code: "ORG_HAS_NO_OWN_BOOKS",
        message:
          "Un club n'a pas de comptes propres : passe par une demande auprès de la trésorerie du BDE.",
      });
    }
    return { org, books: orgScope(org.id) };
  }

  /**
   * The line an operation lands on when the org does not pick one.
   *
   * Never null in practice: every organization gets an ORG_LINE when it is
   * created. It matters because the statement filters on the org's spending
   * entities, so an operation with no line would vanish from the very page that
   * recorded it.
   */
  async defaultLineFor(orgId: string): Promise<string> {
    const page = await this.spendingEntitiesService.list({
      parentOrgId: orgId,
      kind: SpendingEntityKind.ORG_LINE,
      limit: 1,
    });
    const line = page.data[0]?.id;
    // Every organization gets an ORG_LINE when it is created, so this is a
    // broken invariant rather than a user error, and it fails loudly on
    // purpose. Returning null would let the operation be recorded with no line
    // at all, and the statement selects by the org's spending entities: the
    // money would vanish from the very page that just recorded it, which is the
    // worst way for an accounting tool to be wrong.
    if (!line) {
      throw new NotFoundException(
        "Cette organisation n'a pas de ligne comptable par défaut. Contacte le BDE.",
      );
    }
    return line;
  }

  /** Which books this org's own money lives on. */
  booksFor(org: CallerOrg): Promise<TreasuryScope> | TreasuryScope {
    return ownBooks(org.type)
      ? orgScope(org.id)
      : this.organizations.umbrellaOrgId().then(bdeScope);
  }

  /** The org's own statement, or one of its lines', over the window (or the full ledger). */
  async statementFor(
    user: AuthenticatedUser,
    range: { from?: string; to?: string; spendingEntityId?: string },
  ): Promise<AccountStatement> {
    const org = await this.resolveTreasuryOrg(user);
    const statement = await this.computeStatement(org, range);
    // A line's relevé reads by the line alone, so on the BDE's books a club
    // could ask for any other club's line by id. A 404, like `assertOwnedBy`:
    // it has no business learning the line exists.
    if (range.spendingEntityId && statement.context.orgId !== org.id) {
      throw new NotFoundException(`Spending entity ${range.spendingEntityId} not found`);
    }
    return statement;
  }

  async summary(user: AuthenticatedUser): Promise<MyOrgTreasurySummary> {
    const org = await this.resolveTreasuryOrg(user);
    const mandateYear = await this.mandates.defaultYearFor(org.id);
    const [lines, entityPage] = await Promise.all([
      this.budgets.listForOrg(org.id, mandateYear),
      this.spendingEntitiesService.list({ parentOrgId: org.id, limit: 200 }),
    ]);
    const ownEntities = entityPage.data.map((e) => ({ id: e.id, name: e.name, kind: e.kind }));
    const allocated = lines.reduce((sum, l) => sum + Number(l.allocatedAmount), 0);

    const subventionLines = lines.map((l) => ({
      id: l.id,
      name: l.name,
      spendingEntityId: l.spendingEntityId,
      spendingEntityName: l.spendingEntityName,
      allocatedAmount: l.allocatedAmount,
      comments: l.comments,
    }));

    // Two windows, two different questions: the mandate window answers "how much
    // of this year is accounted for", the open window answers "how much do we
    // have right now" — an org carries money across mandates, so they differ.
    const window = this.mandate.mandateWindow(mandateYear);
    const [mandateStatement, lifetime] = await Promise.all([
      this.computeStatement(org, window),
      this.computeStatement(org, {}),
    ]);

    const keepsOwnBooks = ownBooks(org.type);

    /**
     * `spent` means "how much of the subvention the BDE has paid out on this
     * org's behalf", which only exists where the BDE holds the money. For an
     * association the BDE grants a lump sum and the association spends its own
     * money afterwards, so subtracting its expenses from the subvention would
     * be comparing two unrelated numbers. It stays null, and `remaining` is
     * what is still unpromised.
     */
    const spent = keepsOwnBooks ? null : Number(mandateStatement.totals.expense);

    return {
      org,
      mandateYear,
      ownBooks: keepsOwnBooks,
      subvention: {
        allocated: allocated.toFixed(2),
        lines: subventionLines,
        spent: spent === null ? null : spent.toFixed(2),
        remaining: (allocated - (spent ?? 0)).toFixed(2),
      },
      balance: {
        income: lifetime.totals.income,
        expense: lifetime.totals.expense,
        net: lifetime.totals.net,
        count: lifetime.totals.count,
      },
      entities: this.breakdown(mandateStatement, subventionLines),
      spendingEntities: ownEntities,
    };
  }

  /**
   * The org's budget prévisionnel, with what actually happened against it.
   *
   * The window is the point of this method. A club's actuals are the BDE's
   * ledger rows attributed to it, so its plan is measured over the BDE mandate
   * (Feb→Feb). An association's come from its own books, so its plan is
   * measured over its own exercice comptable (1 Sept → 31 Aug). Same year
   * label, different period, and comparing a plan against the wrong one would
   * be off by six months without looking wrong.
   */
  async budget(user: AuthenticatedUser, mandateYear?: string): Promise<OrgBudgetSummary> {
    const org = await this.resolveTreasuryOrg(user);
    const year = mandateYear ?? (await this.mandates.defaultYearFor(org.id));
    const window = ownBooks(org.type)
      ? this.mandate.exerciceWindow(year)
      : this.mandate.mandateWindow(year);

    const [rows, statement] = await Promise.all([
      this.orgBudgets.listForOrg(org.id, year),
      this.computeStatement(org, window),
    ]);

    const actuals: ActualsByEntity = new Map();
    for (const row of statement.rows) {
      if (!row.spendingEntityId) continue;
      const bucket = actuals.get(row.spendingEntityId) ?? { INCOME: 0, EXPENSE: 0 };
      bucket[row.direction] += Number(row.amount);
      actuals.set(row.spendingEntityId, bucket);
    }

    const lines = this.orgBudgets.withActuals(rows, actuals);
    const sum = (
      pick: (l: (typeof lines)[number]) => string | null,
      direction: "INCOME" | "EXPENSE",
    ) =>
      lines
        .filter((l) => l.direction === direction)
        .reduce((total, l) => total + Number(pick(l) ?? 0), 0);

    const plannedIncome = sum((l) => l.plannedAmount, "INCOME");
    const plannedExpense = sum((l) => l.plannedAmount, "EXPENSE");
    // Totalled from the statement, not from the lines: every real movement
    // counts, including spend on entities nobody planned for. A total that only
    // added up the planned lines would quietly flatter an overspend.
    const actualIncome = Number(statement.totals.income);
    const actualExpense = Number(statement.totals.expense);

    return {
      mandateYear: year,
      from: window.from,
      to: window.to,
      lines,
      totals: {
        plannedIncome: plannedIncome.toFixed(2),
        plannedExpense: plannedExpense.toFixed(2),
        plannedNet: (plannedIncome - plannedExpense).toFixed(2),
        actualIncome: actualIncome.toFixed(2),
        actualExpense: actualExpense.toFixed(2),
        actualNet: (actualIncome - actualExpense).toFixed(2),
      },
    };
  }

  /**
   * The org's own analytic lines: create, edit, remove.
   *
   * `resolveTreasuryOrg`, not `resolveOwnBooks`, because BOTH org types need
   * them. A club writes nothing to the ledger, but it still points a treasury
   * request at a line, and it should not have to ask the BDE to mint one.
   *
   * Two sources feed this axis and the row does not record which: the BDE
   * creates a line when a subvention is allocated to a project, and an
   * organization creates one to classify its own spending. What tells them
   * apart is whether a `budget_allocation` points at the line.
   */
  async listLines(user: AuthenticatedUser, query: SpendingEntityQueryDto) {
    const org = await this.resolveTreasuryOrg(user);
    return this.spendingEntitiesService.list({ ...query, parentOrgId: org.id });
  }

  async createLine(user: AuthenticatedUser, dto: CreateMyOrgSpendingEntityDto) {
    const org = await this.resolveTreasuryOrg(user);
    // Parent forced from the session, never read from the body.
    return this.spendingEntitiesService.create({ ...dto, parentOrgId: org.id });
  }

  async updateLine(user: AuthenticatedUser, id: string, dto: UpdateMyOrgSpendingEntityDto) {
    const org = await this.resolveTreasuryOrg(user);
    return this.spendingEntitiesService.update(id, dto, { restrictToOrg: org.id });
  }

  async archiveLine(user: AuthenticatedUser, id: string) {
    const org = await this.resolveTreasuryOrg(user);
    await this.spendingEntitiesService.archive(id, { restrictToOrg: org.id });
  }

  /** Create, edit and remove budget lines all take the org from the session. */
  async createBudgetLine(user: AuthenticatedUser, dto: CreateOrgBudgetLineDto) {
    const org = await this.resolveTreasuryOrg(user);
    return this.orgBudgets.create(org.id, dto);
  }

  async updateBudgetLine(user: AuthenticatedUser, id: string, dto: UpdateOrgBudgetLineDto) {
    const org = await this.resolveTreasuryOrg(user);
    return this.orgBudgets.update(id, org.id, dto);
  }

  async archiveBudgetLine(user: AuthenticatedUser, id: string) {
    const org = await this.resolveTreasuryOrg(user);
    return this.orgBudgets.archive(id, org.id);
  }

  /**
   * Group the mandate's rows per spending entity — this is what turns "we spent
   * 3 400 €" into "Gala: 2 100 €, matériel: 1 300 €".
   *
   * Keyed on the entity NAME rather than its id because statement rows only
   * carry the name. That is safe here and only here: names are unique per parent
   * org (`spending_entities_parent_name_uniq`) and this statement is already
   * scoped to a single org.
   */
  private breakdown(
    statement: AccountStatement,
    lines: { spendingEntityName: string | null; allocatedAmount: string }[],
  ): MyOrgEntityBreakdown[] {
    const acc = new Map<string, { allocated: number; income: number; expense: number }>();
    const bucket = (name: string) => {
      let b = acc.get(name);
      if (!b) {
        b = { allocated: 0, income: 0, expense: 0 };
        acc.set(name, b);
      }
      return b;
    };

    // Allocations first, so an entity with a budget but no spend still shows up.
    for (const line of lines) {
      if (line.spendingEntityName)
        bucket(line.spendingEntityName).allocated += Number(line.allocatedAmount);
    }
    for (const row of statement.rows) {
      const b = bucket(row.spendingEntityName ?? "Non affecté");
      if (row.direction === "INCOME") b.income += Number(row.amount);
      else b.expense += Number(row.amount);
    }

    return [...acc.entries()]
      .map(([name, b]) => ({
        name,
        allocated: b.allocated.toFixed(2),
        income: b.income.toFixed(2),
        expense: b.expense.toFixed(2),
        net: (b.income - b.expense).toFixed(2),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Same open-ended date semantics as the BDE-side report: `from` alone closes
   * at today, `to` alone leaves the start open, neither runs the full ledger.
   */
  private async computeStatement(
    org: CallerOrg,
    range: { from?: string; to?: string; spendingEntityId?: string },
  ) {
    const today = new Date().toISOString().slice(0, 10);
    return this.statement.compute(
      {
        // The analytic axis is the org either way. What changes is WHOSE BOOKS
        // the rows come from: a club's money sits on the BDE's accounts, an
        // association's on its own.
        orgId: org.id,
        spendingEntityId: range.spendingEntityId,
        from: range.from,
        to: range.to || (range.from ? today : undefined),
      },
      await this.booksFor(org),
    );
  }
}
