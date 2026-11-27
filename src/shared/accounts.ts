/**
 * The primary administrator login is fixed by the organisation. Production
 * setup (create-admin CLI, migrate seed) always creates exactly this account,
 * so a deployment engineer cannot choose a different admin login.
 * Additional administrators can still be added from Settings → Administrators.
 */
export const PRIMARY_ADMIN_USERNAME = 'admin@techsarasolutions.com';
export const PRIMARY_ADMIN_DISPLAY_NAME = 'Techsara HR Admin';
