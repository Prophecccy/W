import { flushSecurityAlerts, logSecurityEvent } from "../_lib/audit.js";
import { enforceCorsAndCsrf } from "../_lib/cors.js";
import { sendJson, type ApiRequest, type ApiResponse } from "../_lib/http.js";
import { readSessionFromRequest } from "../_lib/rbac.js";
import { ServerConfigurationError } from "../_lib/session.js";

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  try {
    if (!enforceCorsAndCsrf(req, res, { methods: ["GET", "OPTIONS"] })) return;

    if (req.method !== "GET") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }

    const session = readSessionFromRequest(req);
    if (!session) {
      sendJson(res, 200, { authenticated: false, user: null });
      return;
    }

    sendJson(res, 200, {
      authenticated: true,
      user: {
        uid: session.uid,
        email: session.email,
        displayName: session.name,
        photoURL: session.picture,
        role: session.role,
      },
    });
  } catch (err) {
    if (err instanceof ServerConfigurationError) {
      logSecurityEvent({
        owasp: "A09",
        event: "AUTH_SESSION_CONFIG_ERROR",
        severity: "HIGH",
        req,
        reason: err.message,
      });
      sendJson(res, 500, { error: "server_configuration_error" });
      return;
    }
    sendJson(res, 500, { error: "internal_error" });
  } finally {
    await flushSecurityAlerts();
  }
}
