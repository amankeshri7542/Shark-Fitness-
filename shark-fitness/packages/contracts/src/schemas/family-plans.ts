import { z } from 'zod';
import { Id, IsoDate } from './identity.js';
import { FamilyRules } from './membership.js';

/* ============================================================================
   Family and couple plans (S04 round 2). The payer's membership is the
   primary; dependents are other members of the gym linked to it, each with a
   linked membership that shares the primary's dates. Rules: `FamilyRules`.
   ========================================================================= */

/** `POST /v1/admin/billing/members/:memberId/family/dependents`. */
export const AddDependentInput = z
  .object({
    /** An existing member of this gym with no current membership of their own. */
    memberId: Id,
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
export type AddDependentInput = z.infer<typeof AddDependentInput>;

/** `POST …/family/dependents/:dependentMemberId/remove`. Ends their access today, no refund. */
export const RemoveDependentInput = z.object({ reason: z.string().trim().min(3).max(500) }).strict();
export type RemoveDependentInput = z.infer<typeof RemoveDependentInput>;

export const FamilyPerson = z.object({
  memberId: Id,
  memberNo: z.string(),
  name: z.string(),
});
export type FamilyPerson = z.infer<typeof FamilyPerson>;

export const FamilyDependent = FamilyPerson.extend({
  membershipId: Id,
  /** The day they were linked, on the payer's home-branch calendar. */
  linkedOn: IsoDate,
  state: z.string(),
});
export type FamilyDependent = z.infer<typeof FamilyDependent>;

/** `GET …/members/:memberId/family` and `GET /v1/member/billing/membership/family`. */
export const FamilyView = z.object({
  /** `none`: no current membership, or one that covers only its payer and is not linked. */
  role: z.enum(['primary', 'dependent', 'none']),
  /** The primary membership the family shares. Null when role is `none`. */
  membershipId: Id.nullable(),
  primary: FamilyPerson.nullable(),
  rules: FamilyRules,
  /** People covered now, the payer included. */
  seatsUsed: z.number().int(),
  seatsLeft: z.number().int(),
  state: z.string().nullable(),
  startedOn: IsoDate.nullable(),
  endsOn: IsoDate.nullable(),
  dependents: z.array(FamilyDependent),
});
export type FamilyView = z.infer<typeof FamilyView>;
