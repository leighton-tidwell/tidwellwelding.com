// PR previews gate /admin behind ?key= (scripts/preview-config.mjs); a run
// against one passes that key in as E2E_ADMIN_KEY. Locally it's unset.
const key = process.env.E2E_ADMIN_KEY;
export const ADMIN_URL = key
  ? `/admin?key=${encodeURIComponent(key)}`
  : "/admin";
