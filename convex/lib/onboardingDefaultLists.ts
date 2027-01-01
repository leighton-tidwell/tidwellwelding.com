/** In the order an owner gets them. The three time videos are for staff too. */
const clock = "How do I clock in and out?";
const approve = "How do I check and approve a week?";
const correct = "How do I fix someone’s time?";

export const videos = [
  "How do I quote a job for a company?",
  "How do I turn a quote into a paid invoice?",
  "How do I do a job for one person?",
  "How do I turn a website request into a quote?",
  "What do I do when plans change?",
  "How do I fix, hide or share something?",
  clock,
  approve,
  correct,
  "How do I write and send a proposal?",
  "How do I bill a job in steps?",
  "How do I archive a job and bring it back?",
];

export const agreement = "How and when you get paid";
export const byRole = {
  employee: [clock],
  manager: [clock, approve],
  hr: [clock, approve, correct],
  owner: videos,
};

const roles = Object.keys(byRole) as (keyof typeof byRole)[];
export const defaultLists = roles.flatMap((role) => {
  const titles = byRole[role];
  return [
    { role, workType: "employee" as const, titles },
    {
      role,
      workType: "contractor" as const,
      titles: role === "owner" ? titles : [agreement, ...titles],
    },
  ];
});
