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
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AllowGroups } from "@common/auth/decorators/groups.decorator";
import { RequireGrant } from "@common/auth/decorators/grant.decorator";
import { AuthGroup, GrantLevel } from "@common/auth/types";
import { Audit } from "@common/audit/audit.decorator";
import { TreasuryNotesService } from "../services/treasury-notes.service";
import {
  CreateNoteColumnDto,
  CreateNoteDto,
  UpdateNoteColumnDto,
  UpdateNoteDto,
} from "../dto/treasury-note.dto";

@ApiTags("treasury / notes")
@ApiBearerAuth()
@Controller("treasury/notes")
@AllowGroups(AuthGroup.BDI, AuthGroup.BDE_STAFF)
export class TreasuryNotesController {
  constructor(private readonly notes: TreasuryNotesService) {}

  @Get()
  @RequireGrant("treasury", GrantLevel.READ)
  @ApiOperation({ summary: "The whole board: columns by position, each with its notes" })
  board() {
    return this.notes.board();
  }

  @Post("columns")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_note_column" })
  @ApiOperation({ summary: "Add a column at the end of the board" })
  createColumn(@Body() dto: CreateNoteColumnDto) {
    return this.notes.createColumn(dto);
  }

  @Patch("columns/:id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_note_column", idFrom: "param" })
  @ApiOperation({ summary: "Rename or move a column" })
  updateColumn(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateNoteColumnDto) {
    return this.notes.updateColumn(id, dto);
  }

  @Delete("columns/:id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "treasury_note_column", idFrom: "param" })
  @ApiOperation({ summary: "Delete a column and every note in it" })
  async removeColumn(@Param("id", ParseUUIDPipe) id: string) {
    await this.notes.removeColumn(id);
  }

  @Post()
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_note" })
  @ApiOperation({ summary: "Add a note at the end of its column" })
  createNote(@Body() dto: CreateNoteDto) {
    return this.notes.createNote(dto);
  }

  @Patch(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @Audit({ entityType: "treasury_note", idFrom: "param" })
  @ApiOperation({ summary: "Edit a note, or move it within or across columns" })
  updateNote(@Param("id", ParseUUIDPipe) id: string, @Body() dto: UpdateNoteDto) {
    return this.notes.updateNote(id, dto);
  }

  @Delete(":id")
  @RequireGrant("treasury", GrantLevel.WRITE)
  @HttpCode(204)
  @Audit({ entityType: "treasury_note", idFrom: "param" })
  async removeNote(@Param("id", ParseUUIDPipe) id: string) {
    await this.notes.removeNote(id);
  }
}
