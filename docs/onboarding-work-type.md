# Work type

A person's work type says how they work for the shop: **Contractor** or **On payroll** (stored as `contractor` or `employee`, in `workType` on their account). It helps decide which onboarding documents they can be given (see [Required onboarding](admin-rbac-jobs.md)). It is not their role, and it changes nothing about their access or pay. Together with the role it also says which [default list](onboarding-default-list.md) they get: another work type gives them what is on the new list and they never had.

Nobody is invited without one, except as an owner or developer.

| When                                                                                        | What happens to the work type                                          |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Someone is invited as Employee, Manager or HR                                               | The invite has to say it. Without it, the invite is refused.           |
| Someone is invited as Owner or Developer                                                    | It may be left out, and then none is stored. One that is sent is kept. |
| A person with none gets the role Employee, Manager or HR, also when they had no role before | It becomes Contractor.                                                 |
| A person who already has one gets another role                                              | It stays as it is.                                                     |
| Someone becomes Owner or Developer                                                          | It stays as it is, also when there is none.                            |

A refused invite makes no account, link or audit line, and sends no email. It says: "Choose a work type: Contractor or On payroll. If you don't see that choice, reload the page."

Contractor filled in at a role change gets its own `user.workType` line in the audit log, next to the `user.role` line. If it is wrong, someone who may manage that person can correct it on their page in People (`people:setWorkType`). While the onboarding lock is on, only the owner's account can set On payroll for somebody who still has required tasks, and nobody can for an owner or developer ([the onboarding lock](onboarding-lock.md#setting-somebody-to-on-payroll)).

An account made before invites asked for a work type may still have none. It stays that way until someone sets one, or until the person's role changes to Employee, Manager or HR. An account made on the command line with `auth:createAdminUser` also starts without one, whatever its role.
