import { createHash } from "node:crypto";

/**
 * A push endpoint as the Devices page hands it to the browser: its SHA-256, so the page can tell whether the site
 * holds this phone's subscription without sending the endpoints themselves (each is a capability URL).
 */
export const endpointHash = (endpoint: string): string => createHash("sha256").update(endpoint).digest("hex");
