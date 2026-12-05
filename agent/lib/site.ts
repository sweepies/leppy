// Where Leppy lives on the web and on the phone network.

// Vercel sets VERCEL_PROJECT_PRODUCTION_URL (host only) on deployments.
export const SITE_URL = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : "http://localhost:3000";

// The address of the deployment that is answering. On production it is the
// site itself; on a preview deployment it is that preview, so a board link
// made there opens there.
export const DEPLOYMENT_URL = process.env.VERCEL_ENV === "preview" && process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : SITE_URL;

// The public guide to everything Leppy does and how to try the demo (apps/web/app/guide).
export const GUIDE_URL = `${SITE_URL}/guide`;

// Keiki's shared iMessage number and this agent's join code on it.
export const LEPPY_NUMBER = "+17796251378";
export const LEPPY_JOIN_CODE = "9L55KH";
