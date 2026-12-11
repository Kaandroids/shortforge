// The first user of the throwaway test stack. The values are for a local stack that is removed
// after the run; `E2E_ADMIN_USERNAME` and `E2E_ADMIN_PASSWORD` override them.
export const adminUsername = process.env['E2E_ADMIN_USERNAME'] || 'e2e-admin';
export const adminPassword = process.env['E2E_ADMIN_PASSWORD'] || 'e2e-admin-password-1';
