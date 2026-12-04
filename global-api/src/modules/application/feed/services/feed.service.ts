import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { and, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE_CONNECTION, type Database } from "@common/database/database.module";
import { FilesService } from "@common/files/files.service";
import { feedPosts, type FeedPost } from "../entities/feed-post.schema";
import { organizations } from "@modules/organizations/entities/organization.schema";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { AppSubmissionsService } from "@modules/application/content/services/app-submissions.service";
import {
  AuthGroup,
  GrantLevel,
  effectiveOrgId,
  userHasGrant,
  type AuthenticatedUser,
} from "@common/auth/types";
import { FEED_POST_PUBLISHED, type FeedPostPublishedPayload } from "@common/events/feed.events";
import type { EventModerationEventPayload } from "@common/events/events.events";
import type { PaginatedResult } from "@common/dto/pagination.dto";
import type {
  CreateFeedPostDto,
  FeedModerationQueryDto,
  FeedPostKind,
  FeedQueryDto,
  UpdateFeedPostDto,
} from "../dto/feed-post.dto";

/** A feed post enriched with the author org's name (for the dashboard lists). */
export interface FeedPostWithOrg extends FeedPost {
  authorOrgName: string | null;
}

/** The student-facing shape served by the public timeline. */
export interface FeedPostPublic {
  id: string;
  kind: FeedPostKind;
  authorOrgId: string | null;
  authorOrgName: string;
  authorOrgType: "UMBRELLA" | "CLUB" | "ASSOCIATION";
  authorLogoUrl: string | null;
  title: string;
  body: string;
  coverImageUrl: string | null;
  isPinned: boolean;
  eventId: string | null;
  publishedAt: Date | null;
}

/** The states `submit` accepts. Unused by `update` since GENERAL-110 (no edit lock). */
const EDITABLE_STATUSES: FeedPost["moderationStatus"][] = ["DRAFT", "REJECTED"];
const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const UMBRELLA_LABEL = "BDE";

/**
 * Owns the `feed_posts` table and the post lifecycle. An A&C writes a DRAFT and
 * publishes it itself (DRAFT → APPROVED, no BDE review since GENERAL-110, as for
 * events); BDE/BDI posts are written already APPROVED. Going live fans out to the
 * org's followers via `FEED_POST_PUBLISHED`. The PENDING/REJECTED review path is
 * kept, unrouted, for when review comes back.
 */
/** Feed activity for one authoring org, for the A&C overview. */
export interface FeedOrgSummary {
  published: number;
  pending: number;
  lastAt: string | null;
}

@Injectable()
export class FeedService {
  constructor(
    @Inject(DATABASE_CONNECTION) private readonly db: Database,
    private readonly orgs: OrganizationsService,
    private readonly submissions: AppSubmissionsService,
    private readonly emitter: EventEmitter2,
    private readonly files: FilesService,
  ) {}

  /** Validate + store a cover image, returning its public URL. */
  async uploadImage(file: Express.Multer.File): Promise<{ url: string }> {
    if (!file) throw new BadRequestException("Aucun fichier reçu.");
    if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
      throw new BadRequestException("Format non supporté (PNG, JPEG, WEBP ou GIF).");
    }
    const stored = await this.files.saveFile("feed", file, "image");
    return { url: `/api/feed/images/${stored.filename}` };
  }

  // ── Author: writing ────────────────────────────────────────────────────────

  async create(dto: CreateFeedPostDto, user: AuthenticatedUser): Promise<FeedPostWithOrg> {
    const own = effectiveOrgId(user);
    const isAc = user.group === AuthGroup.AC_ACCOUNT;
    if (isAc && !own) {
      throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée.");
    }
    // An A&C needs no grant here: the AcModule guard bounds it to its own space.
    // BDE/BDI publish instantly, which requires the `application` WRITE grant (BDI bypasses) — the same bar
    // as authoring info-content.
    if (!isAc && !userHasGrant(user, "application", GrantLevel.WRITE)) {
      throw new ForbiddenException(
        "Publication réservée aux membres du BDE disposant du droit « application ».",
      );
    }
    // A&C (and a BDI acting as one) author a DRAFT owned by that org. BDE/BDI acting
    // as the umbrella publish immediately — as the BDE (null) or attributed to an org.
    const authorOrgId = isAc ? own : (dto.authorOrgId ?? own ?? null);
    const status: FeedPost["moderationStatus"] = isAc ? "DRAFT" : "APPROVED";
    const now = new Date();
    const [row] = await this.db
      .insert(feedPosts)
      .values({
        // Authored posts are always ARTICLE; EVENT_ANNOUNCEMENT is system-created.
        kind: "ARTICLE",
        authorOrgId,
        title: dto.title,
        body: dto.body ?? "",
        coverImageUrl: dto.coverImageUrl ?? null,
        moderationStatus: status,
        reviewedBy: status === "APPROVED" ? user.sub : null,
        reviewedAt: status === "APPROVED" ? now : null,
        publishedAt: status === "APPROVED" ? now : null,
        createdBy: user.sub,
      })
      .returning();
    await this.fanOutIfPublished(row);
    return this.withOrg(row);
  }

  async update(
    id: string,
    dto: UpdateFeedPostDto,
    user: AuthenticatedUser,
  ): Promise<FeedPostWithOrg> {
    await this.requireOwn(id, user);
    // GENERAL-110: no moderation lock. It froze an A&C post to what the BDE
    // reviewed, and with no review there is nothing to stay in sync with. To bring
    // review back, refuse here when the caller is an AC_ACCOUNT and the status is
    // not in EDITABLE_STATUSES.
    const patch: Partial<typeof feedPosts.$inferInsert> = { updatedAt: new Date() };
    if (dto.title !== undefined) patch.title = dto.title;
    if (dto.body !== undefined) patch.body = dto.body || "";
    if (dto.coverImageUrl !== undefined) patch.coverImageUrl = dto.coverImageUrl || null;
    const [row] = await this.db
      .update(feedPosts)
      .set(patch)
      .where(eq(feedPosts.id, id))
      .returning();
    return this.withOrg(row);
  }

  /**
   * Put a post live with no BDE review (GENERAL-110): what `approve` does, from any
   * state but APPROVED, so a row left PENDING from before goes live too.
   */
  async publish(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus === "APPROVED") return existing; // idempotent
    return this.markApproved(existing.id, user);
  }

  /**
   * Submit for BDE validation (DRAFT|REJECTED → PENDING). Unrouted since
   * GENERAL-110, which points POST :id/submit at `publish`; kept, with the
   * moderation queue, for when review comes back.
   */
  async submit(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus === "PENDING") return existing; // idempotent
    if (!EDITABLE_STATUSES.includes(existing.moderationStatus)) {
      throw new BadRequestException("Seuls les brouillons peuvent être soumis à validation.");
    }
    const now = new Date();
    const [row] = await this.db
      .update(feedPosts)
      .set({ moderationStatus: "PENDING", submittedBy: user.sub, submittedAt: now, updatedAt: now })
      .where(eq(feedPosts.id, id))
      .returning();
    return row;
  }

  /** Pull a pending post back to draft (PENDING → DRAFT). */
  async withdraw(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    const existing = await this.requireOwn(id, user);
    if (existing.moderationStatus !== "PENDING") {
      throw new BadRequestException("Aucune validation en attente à retirer.");
    }
    const [row] = await this.db
      .update(feedPosts)
      .set({ moderationStatus: "DRAFT", submittedAt: null, updatedAt: new Date() })
      .where(eq(feedPosts.id, id))
      .returning();
    return row;
  }

  /** Soft-delete a post (author takedown). */
  async archive(id: string, user: AuthenticatedUser): Promise<void> {
    await this.requireOwn(id, user);
    await this.db
      .update(feedPosts)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(feedPosts.id, id));
  }

  // ── Author: reads ──────────────────────────────────────────────────────────

  async listMine(
    query: FeedQueryDto,
    user: AuthenticatedUser,
  ): Promise<PaginatedResult<FeedPostWithOrg>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(feedPosts.deletedAt)];
    if (user.group === AuthGroup.AC_ACCOUNT) {
      const own = effectiveOrgId(user);
      if (!own)
        throw new ForbiddenException("Votre compte de service n'a pas d'organisation associée.");
      conditions.push(eq(feedPosts.authorOrgId, own));
    } else if (query.authorOrgId) {
      conditions.push(eq(feedPosts.authorOrgId, query.authorOrgId));
    }
    if (query.moderationStatus)
      conditions.push(eq(feedPosts.moderationStatus, query.moderationStatus));
    return this.paginate(and(...conditions), page, limit);
  }

  /** Feed activity per authoring org, batched. */
  async summaryByAuthorOrg(orgIds: string[]): Promise<Map<string, FeedOrgSummary>> {
    const map = new Map<string, FeedOrgSummary>();
    if (orgIds.length === 0) return map;
    const rows = await this.db
      .select({
        orgId: feedPosts.authorOrgId,
        published: sql<number>`count(*) filter (
          where ${feedPosts.moderationStatus} = 'APPROVED'
        )::int`,
        pending: sql<number>`count(*) filter (
          where ${feedPosts.moderationStatus} = 'PENDING'
        )::int`,
        lastAt: sql<Date | null>`max(${feedPosts.publishedAt}) filter (
          where ${feedPosts.moderationStatus} = 'APPROVED'
        )`,
      })
      .from(feedPosts)
      .where(and(isNull(feedPosts.deletedAt), inArray(feedPosts.authorOrgId, orgIds)))
      .groupBy(feedPosts.authorOrgId);
    for (const row of rows) {
      // authorOrgId is nullable (null = the BDE umbrella), but inArray already
      // excluded those rows.
      if (!row.orgId) continue;
      map.set(row.orgId, {
        published: row.published,
        pending: row.pending,
        lastAt: row.lastAt ? new Date(row.lastAt).toISOString() : null,
      });
    }
    return map;
  }

  async findOwn(id: string, user: AuthenticatedUser): Promise<FeedPostWithOrg> {
    const row = await this.requireOwn(id, user);
    return this.withOrg(row);
  }

  // ── BDE moderation ─────────────────────────────────────────────────────────

  async listForModeration(
    query: FeedModerationQueryDto,
  ): Promise<PaginatedResult<FeedPostWithOrg>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const conditions: SQL[] = [isNull(feedPosts.deletedAt)];
    if (query.status) conditions.push(eq(feedPosts.moderationStatus, query.status));
    return this.paginate(and(...conditions), page, limit);
  }

  async findForModeration(id: string): Promise<FeedPostWithOrg> {
    const row = await this.requireExisting(id);
    return this.withOrg(row);
  }

  /** Approve a pending A&C post — it goes live and its org's followers are notified. */
  async approve(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    await this.requirePending(id);
    return this.markApproved(id, user);
  }

  /** The one way an A&C post goes live: stamp it, then notify its org's followers. */
  private async markApproved(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    const now = new Date();
    const [row] = await this.db
      .update(feedPosts)
      .set({
        moderationStatus: "APPROVED",
        reviewedBy: user.sub,
        reviewedAt: now,
        rejectionReason: null,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(feedPosts.id, id))
      .returning();
    await this.fanOutIfPublished(row);
    return row;
  }

  /** Reject a pending post with a reason — the author can fix it and resubmit. */
  async reject(id: string, user: AuthenticatedUser, reason: string): Promise<FeedPost> {
    await this.requirePending(id);
    const now = new Date();
    const [row] = await this.db
      .update(feedPosts)
      .set({
        moderationStatus: "REJECTED",
        reviewedBy: user.sub,
        reviewedAt: now,
        rejectionReason: reason,
        updatedAt: now,
      })
      .where(eq(feedPosts.id, id))
      .returning();
    return row;
  }

  async pin(id: string): Promise<FeedPost> {
    await this.requireExisting(id);
    const [row] = await this.db
      .update(feedPosts)
      .set({ pinnedAt: new Date(), updatedAt: new Date() })
      .where(eq(feedPosts.id, id))
      .returning();
    return row;
  }

  async unpin(id: string): Promise<FeedPost> {
    await this.requireExisting(id);
    const [row] = await this.db
      .update(feedPosts)
      .set({ pinnedAt: null, updatedAt: new Date() })
      .where(eq(feedPosts.id, id))
      .returning();
    return row;
  }

  // ── Event cross-post (created by the FeedEventCrosspostListener) ─────────────

  /**
   * Materialize an EVENT_ANNOUNCEMENT feed row for an approved event whose owner
   * opted in. Inserted already APPROVED and, deliberately, WITHOUT a fan-out — the
   * event's own EVENT_APPROVED already notified subscribers (one notification per
   * cross-posted event). Idempotent: a live announcement already existing for the
   * event is left untouched (the partial unique index is the backstop).
   */
  async createEventAnnouncement(p: EventModerationEventPayload): Promise<void> {
    const [existing] = await this.db
      .select({ id: feedPosts.id })
      .from(feedPosts)
      .where(
        and(
          eq(feedPosts.eventId, p.eventId),
          eq(feedPosts.kind, "EVENT_ANNOUNCEMENT"),
          isNull(feedPosts.deletedAt),
        ),
      )
      .limit(1);
    if (existing) return;
    const now = new Date();
    await this.db.insert(feedPosts).values({
      kind: "EVENT_ANNOUNCEMENT",
      authorOrgId: p.ownerOrgId,
      eventId: p.eventId,
      title: p.eventTitle,
      body: "",
      coverImageUrl: p.coverImageUrl ?? null,
      moderationStatus: "APPROVED",
      reviewedBy: p.actorUserId,
      reviewedAt: now,
      publishedAt: now,
      createdBy: p.actorUserId,
    });
  }

  // ── Public timeline (mobile) ───────────────────────────────────────────────

  async listPublic(query: FeedQueryDto): Promise<PaginatedResult<FeedPostPublic>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = and(eq(feedPosts.moderationStatus, "APPROVED"), isNull(feedPosts.deletedAt));
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ post: feedPosts, orgName: organizations.name, orgType: organizations.type })
        .from(feedPosts)
        .leftJoin(organizations, eq(organizations.id, feedPosts.authorOrgId))
        .where(where)
        // Pins first, then newest. The (is not null) guard keeps pins on top
        // regardless of the NULLS ordering of pinned_at.
        .orderBy(
          sql`(${feedPosts.pinnedAt} is not null) desc, ${feedPosts.publishedAt} desc, ${feedPosts.id} desc`,
        )
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(feedPosts)
        .where(where),
    ]);
    const logos = await this.resolveLogos(rows.map((r) => r.post.authorOrgId));
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows.map((r) => this.toPublic(r.post, r.orgName, r.orgType, logos)),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  async findPublic(id: string): Promise<FeedPostPublic> {
    const [row] = await this.db
      .select({ post: feedPosts, orgName: organizations.name, orgType: organizations.type })
      .from(feedPosts)
      .leftJoin(organizations, eq(organizations.id, feedPosts.authorOrgId))
      .where(
        and(
          eq(feedPosts.id, id),
          eq(feedPosts.moderationStatus, "APPROVED"),
          isNull(feedPosts.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException(`Publication ${id} introuvable`);
    const logos = await this.resolveLogos([row.post.authorOrgId]);
    return this.toPublic(row.post, row.orgName, row.orgType, logos);
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private async requireExisting(id: string): Promise<FeedPost> {
    const [row] = await this.db
      .select()
      .from(feedPosts)
      .where(and(eq(feedPosts.id, id), isNull(feedPosts.deletedAt)))
      .limit(1);
    if (!row) throw new NotFoundException(`Publication ${id} introuvable`);
    return row;
  }

  /** Fetch a post and assert the caller owns it (AC accounts are scoped). */
  private async requireOwn(id: string, user: AuthenticatedUser): Promise<FeedPost> {
    const row = await this.requireExisting(id);
    if (user.group === AuthGroup.AC_ACCOUNT && row.authorOrgId !== effectiveOrgId(user)) {
      throw new ForbiddenException("Un compte A&C ne peut gérer que ses propres publications.");
    }
    return row;
  }

  private async requirePending(id: string): Promise<FeedPost> {
    const row = await this.requireExisting(id);
    if (row.moderationStatus !== "PENDING") {
      throw new BadRequestException("Seules les publications en attente peuvent être validées.");
    }
    return row;
  }

  private async paginate(
    where: SQL | undefined,
    page: number,
    limit: number,
  ): Promise<PaginatedResult<FeedPostWithOrg>> {
    const [rows, totalRows] = await Promise.all([
      this.db
        .select({ post: feedPosts, orgName: organizations.name })
        .from(feedPosts)
        .leftJoin(organizations, eq(organizations.id, feedPosts.authorOrgId))
        .where(where)
        .orderBy(desc(feedPosts.createdAt))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(feedPosts)
        .where(where),
    ]);
    const total = totalRows[0]?.count ?? 0;
    return {
      data: rows.map((r) => ({ ...r.post, authorOrgName: r.orgName })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
    };
  }

  private async withOrg(post: FeedPost): Promise<FeedPostWithOrg> {
    if (!post.authorOrgId) return { ...post, authorOrgName: UMBRELLA_LABEL };
    const org = await this.orgs.findById(post.authorOrgId).catch(() => null);
    return { ...post, authorOrgName: org?.name ?? null };
  }

  /** Latest-approved A&C logo per org id (empty for the BDE umbrella). */
  private async resolveLogos(orgIds: (string | null)[]): Promise<Map<string, string>> {
    const ids = [...new Set(orgIds.filter((x): x is string => !!x))];
    const profiles = await this.submissions.getLiveAcProfiles(ids);
    const map = new Map<string, string>();
    for (const [orgId, payload] of profiles) {
      if (payload.logoUrl) map.set(orgId, payload.logoUrl);
    }
    return map;
  }

  private toPublic(
    post: FeedPost,
    orgName: string | null,
    orgType: "UMBRELLA" | "CLUB" | "ASSOCIATION" | null,
    logos: Map<string, string>,
  ): FeedPostPublic {
    return {
      id: post.id,
      kind: post.kind,
      authorOrgId: post.authorOrgId,
      authorOrgName: post.authorOrgId ? (orgName ?? "Association") : UMBRELLA_LABEL,
      authorOrgType: post.authorOrgId ? (orgType ?? "CLUB") : "UMBRELLA",
      authorLogoUrl: post.authorOrgId ? (logos.get(post.authorOrgId) ?? null) : null,
      title: post.title,
      body: post.body,
      coverImageUrl: post.coverImageUrl,
      isPinned: post.pinnedAt !== null,
      eventId: post.eventId,
      publishedAt: post.publishedAt,
    };
  }

  /**
   * Fan out to followers when an A&C post becomes visible. No-op for BDE umbrella
   * posts (authorOrgId null) and for already-notified posts (pushed_at set).
   */
  private async fanOutIfPublished(post: FeedPost): Promise<void> {
    if (post.moderationStatus !== "APPROVED" || !post.authorOrgId || post.pushedAt) return;
    const org = await this.orgs.findById(post.authorOrgId).catch(() => null);
    await this.db.update(feedPosts).set({ pushedAt: new Date() }).where(eq(feedPosts.id, post.id));
    const payload: FeedPostPublishedPayload = {
      postId: post.id,
      authorOrgId: post.authorOrgId,
      authorOrgName: org?.name ?? null,
      title: post.title,
    };
    this.emitter.emit(FEED_POST_PUBLISHED, payload);
  }
}
