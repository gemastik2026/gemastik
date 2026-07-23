import type { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "node:crypto";

export function createAuthMiddleware(internalToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = req.headers.authorization ?? "";
    if (!auth.startsWith("Bearer ")) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const provided = Buffer.from(auth.slice(7).trim());
    const expected = Buffer.from(internalToken);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    next();
  };
}
