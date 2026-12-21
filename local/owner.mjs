// The seeded owner account (local/seed.mjs creates it). The password is for
// the LOCAL stack only: PR previews take theirs from PREVIEW_OWNER_PASSWORD.
export const OWNER = {
  email: "owner@tidwellwelding.test",
  password: "local-only-password",
};

// One account per other role, all with the owner's password (LOCAL only).
// The employee reports to the manager, so team scoping has a tree to walk;
// the helper reports to nobody.
export const STAFF = [
  {
    email: "developer@tidwellwelding.test",
    name: "Dev Account",
    role: "developer",
    title: "Developer",
  },
  {
    email: "hr@tidwellwelding.test",
    name: "Hana Reyes",
    role: "hr",
    title: "Office manager",
  },
  {
    email: "manager@tidwellwelding.test",
    name: "Mark Lowry",
    role: "manager",
    title: "Crew lead",
  },
  {
    email: "employee@tidwellwelding.test",
    name: "Eli Park",
    role: "employee",
    title: "Welder",
    supervisor: "manager@tidwellwelding.test",
  },
  // A second employee who reports to nobody, so a manager's team has an
  // outside: the manager sees them on a shared job but cannot move them.
  {
    email: "helper@tidwellwelding.test",
    name: "Sam Ortega",
    role: "employee",
    title: "Fitter",
  },
  // Two more on the manager's crew, so the time clock shows someone on break
  // and a shift left open past 12 hours next to Eli's ordinary day.
  {
    email: "fitter@tidwellwelding.test",
    name: "Diego Salas",
    role: "employee",
    title: "Fitter",
    supervisor: "manager@tidwellwelding.test",
  },
  {
    email: "trainee@tidwellwelding.test",
    name: "Tess Moreno",
    role: "employee",
    title: "Shop helper",
    supervisor: "manager@tidwellwelding.test",
  },
];
