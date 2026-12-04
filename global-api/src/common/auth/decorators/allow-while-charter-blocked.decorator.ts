import { SetMetadata } from "@nestjs/common";

export const ALLOW_WHILE_CHARTER_BLOCKED_KEY = "allow_while_charter_blocked";

/**
 * This route keeps working for an association whose charter has lapsed.
 *
 * The OPPOSITE polarity to `@RequireVerifiedStudent()`. That guard fails open
 * because it gates a named surface, so a route forgetting it stays reachable and
 * that is the acceptable default. This one fails closed, because the rule is
 * "remove write, keep read" across every module including ones nobody has
 * written yet, so the classifier is the HTTP verb and this decorator is the
 * exception.
 *
 * Only four kinds of route qualify, and `charter-write-block-coverage.spec.ts`
 * pins the resulting set so a fifth cannot be added quietly:
 *
 *  1. The routes that LEAVE the blocked state. A gate whose only exit is behind
 *     the gate is a lockout, so uploading a charter cannot require a charter.
 *     Recording a mandate and editing the roster are here for the same reason:
 *     re-signing needs a president, and naming the president is a write.
 *  2. Obligations already owed to a student. A blocked association may have two
 *     hundred people holding sealed shotgun entries, and it may be standing at
 *     its own door with a scanner. Its paperwork failure must not become their
 *     problem.
 *  3. Anything that only ever REDUCES: withdrawing a submission, cancelling a
 *     request, removing a member who left. Blocking a removal traps people in
 *     states they are trying to leave and clogs the BDE's own queues.
 *  4. Writes that are really reads, and acknowledgements: the student
 *     typeahead, the audience preview, marking your own notification read.
 *
 * What is NOT here, by design: publishing to students, spending the BDE's money,
 * and sending notifications.
 */
export const AllowWhileCharterBlocked = () => SetMetadata(ALLOW_WHILE_CHARTER_BLOCKED_KEY, true);
