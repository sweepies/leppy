// Where Leppy lives on the web and on the phone network.

// Vercel sets VERCEL_PROJECT_PRODUCTION_URL (host only) on deployments.
export const SITE_URL = process.env.VERCEL_PROJECT_PRODUCTION_URL
  ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
  : "http://localhost:3000";

// Keiki's shared iMessage number and this agent's join code on it.
export const LEPPY_NUMBER = "+17796251378";
export const LEPPY_JOIN_CODE = "9L55KH";
