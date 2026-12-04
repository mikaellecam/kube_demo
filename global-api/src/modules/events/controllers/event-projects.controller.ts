import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { CurrentUser } from "@common/auth/decorators/current-user.decorator";
import { AuthGroup, type AuthenticatedUser } from "@common/auth/types";
import { EventProjectsService } from "../services/event-projects.service";
import { EventProjectTasksService } from "../services/event-project-tasks.service";
import { EventProjectCopyService } from "../services/event-project-copy.service";
import { EventProjectShiftsService } from "../services/event-project-shifts.service";
import { EventProjectBilanService } from "../services/event-project-bilan.service";
import { SetProjectCharacteristicsDto } from "../dto/event-checklist.dto";
import {
  CreateEventProjectDto,
  EventProjectQueryDto,
  SaveDebriefDto,
  UpdateEventProjectDto,
} from "../dto/event-project.dto";

/**
 * The BDE's internal event projects (GENERAL-161). Gated by GROUP, with no
 * `@RequireGrant` and no per-project role, on purpose: every BDE member works on
 * every project. A&C accounts are kept out by the class-level `@AllowGroups`
 * alone, which is why it must stay (GroupsGuard fails open without one).
 *
 * No `@Audit` here: the service writes the project's activity feed itself, with
 * only the fields that changed (GENERAL-164), and the interceptor would add a
 * second row holding the whole form.
 *
 * Its own path rather than `events/projects`: `EventsController` and
 * `EventRosterController` own `events/:id`, and a `ParseUUIDPipe` there would
 * answer 400 to "projects" depending on registration order.
 */
@ApiTags("events")
@ApiBearerAuth()
@Controller("event-projects")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class EventProjectsController {
  constructor(
    private readonly projects: EventProjectsService,
    private readonly tasks: EventProjectTasksService,
    private readonly copier: EventProjectCopyService,
    private readonly shifts: EventProjectShiftsService,
    private readonly bilans: EventProjectBilanService,
  ) {}

  // ── Fixed segments first (route-ordering rule) ─────────────────────────────

  @Get()
  @ApiOperation({ summary: "List event projects, newest start first" })
  list(@Query() query: EventProjectQueryDto) {
    return this.projects.list(query);
  }

  @Get("people")
  @ApiOperation({ summary: "Current-mandate BDE members, for the responsables picker" })
  people() {
    return this.projects.people();
  }

  @Get("attachable-events")
  @ApiOperation({ summary: "BDE app events not linked to any project" })
  attachableEvents() {
    return this.projects.attachableEvents();
  }

  @Get("my-tasks")
  @ApiOperation({ summary: "Mes tâches: the caller's tasks across projects in preparation" })
  myTasks(@CurrentUser() user: AuthenticatedUser) {
    return this.tasks.mine(user);
  }

  @Get("my-shifts")
  @ApiOperation({ summary: "The caller's shifts across projects, for their calendar" })
  myShifts(@CurrentUser() user: AuthenticatedUser) {
    return this.shifts.mine(user);
  }

  @Get("trash")
  @ApiOperation({ summary: "Deleted projects, newest deletion first" })
  trash() {
    return this.projects.trash();
  }

  @Post()
  @ApiOperation({ summary: "Create an event project" })
  async create(@Body() dto: CreateEventProjectDto, @CurrentUser() user: AuthenticatedUser) {
    const project = await this.projects.create(dto, user);
    // The regulatory checklist starts from the characteristics ticked at creation.
    await this.tasks.syncChecklist(project.id, user, { removeStale: false });
    return project;
  }

  // ── Parameterized ──────────────────────────────────────────────────────────

  @Get(":id")
  @ApiOperation({ summary: "Get an event project with its responsables and app events" })
  findOne(@Param("id", ParseUUIDPipe) id: string) {
    return this.projects.findById(id);
  }

  @Post(":id/copy")
  @ApiOperation({
    summary:
      "Start a new edition from this project: tasks, planning, staff slots, documents, vendors and budget, without people or results",
  })
  copy(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: CreateEventProjectDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.copier.copy(id, dto, user);
  }

  @Get(":id/bilan")
  @ApiOperation({
    summary: "The bilan: registrations and check-ins of the app events, tasks, budget, debrief",
  })
  bilan(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.bilans.bilan(id, user);
  }

  @Patch(":id/debrief")
  @ApiOperation({ summary: "Write the bilan's debrief: what worked, what to change" })
  saveDebrief(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SaveDebriefDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.projects.saveDebrief(id, dto, user);
  }

  @Get(":id/activity")
  @ApiOperation({ summary: "What happened in the project and its tasks, newest first" })
  activity(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.activity(id, user);
  }

  @Get(":id/checklist")
  @ApiOperation({ summary: "How many applicable checklist items have no task yet" })
  checklistStatus(@Param("id", ParseUUIDPipe) id: string) {
    return this.tasks.checklistStatus(id);
  }

  @Post(":id/checklist/sync")
  @ApiOperation({ summary: "Add the tasks of applicable checklist items the project is missing" })
  syncChecklist(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.tasks.syncChecklist(id, user, { removeStale: false });
  }

  @Put(":id/characteristics")
  @ApiOperation({
    summary: "Tick the project's characteristics; adds and removes checklist tasks to match",
  })
  async setCharacteristics(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: SetProjectCharacteristicsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await this.projects.setCharacteristics(id, dto.characteristicIds, user);
    const checklist = await this.tasks.syncChecklist(id, user, { removeStale: true });
    return { project: await this.projects.findById(id), checklist };
  }

  @Patch(":id")
  @ApiOperation({ summary: "Update an event project; responsableIds replaces the list" })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventProjectDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const before = await this.projects.requireProject(id);
    const project = await this.projects.update(id, dto, user);
    // A type set on a project created bare ticks its characteristics: the
    // regulatory checklist follows, as it would have at creation.
    if (before.characteristicIds.length === 0 && project.characteristicIds.length > 0) {
      await this.tasks.syncChecklist(id, user, { removeStale: false });
    }
    return project;
  }

  @Delete(":id")
  @HttpCode(204)
  @ApiOperation({ summary: "Delete an event project (refused while app events are attached)" })
  remove(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.remove(id, user);
  }

  @Post(":id/restore")
  @ApiOperation({ summary: "Bring a deleted project back" })
  restore(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.projects.restore(id, user);
  }

  @Put(":id/app-events/:eventId")
  @ApiOperation({ summary: "Attach an existing BDE app event to the project" })
  attach(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.projects.attach(id, eventId, user);
  }

  @Delete(":id/app-events/:eventId")
  @ApiOperation({ summary: "Detach an app event from the project" })
  detach(
    @Param("id", ParseUUIDPipe) id: string,
    @Param("eventId", ParseUUIDPipe) eventId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.projects.detach(id, eventId, user);
  }
}
