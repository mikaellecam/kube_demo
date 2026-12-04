import { Controller, Get, Param, ParseUUIDPipe } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { AuthGroup } from "@common/auth/types";
import { OrganizationsService } from "@modules/organizations/services/organizations.service";
import { SubscriptionsService } from "../services/subscriptions.service";
import {
  NotificationPreferencesService,
  type NotificationCategory,
} from "../services/notification-preferences.service";

/**
 * Read-only admin view (BDI): a given student's A&C subscriptions + notification
 * category toggles, for the dashboard students page. Visual verification only —
 * no mutations. Mirrors the `students` controller's BDI gating.
 */
@ApiTags("subscriptions")
@ApiBearerAuth()
@Controller("students/:studentId/subscriptions")
@AllowGroups(AuthGroup.BDI)
export class AdminStudentSubscriptionsController {
  constructor(
    private readonly subscriptions: SubscriptionsService,
    private readonly preferences: NotificationPreferencesService,
    private readonly orgs: OrganizationsService,
  ) {}

  @Get()
  @ApiOperation({
    summary: "A student's A&C subscriptions + notification toggles (read-only, BDI)",
  })
  async get(@Param("studentId", ParseUUIDPipe) studentId: string): Promise<{
    orgs: { id: string; name: string; type: string }[];
    preferences: Record<NotificationCategory, boolean>;
  }> {
    const [orgIds, preferences, directory] = await Promise.all([
      this.subscriptions.listOrgIdsForStudent(studentId),
      this.preferences.getPreferences(studentId),
      this.orgs.listAcDirectory(),
    ]);
    const byId = new Map(directory.map((o) => [o.id, o]));
    const orgs = orgIds
      .map((id) => byId.get(id))
      .filter((o): o is NonNullable<typeof o> => Boolean(o))
      .map((o) => ({ id: o.id, name: o.name, type: o.type }));
    return { orgs, preferences };
  }
}
