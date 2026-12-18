import { join } from "node:path";

export const E2E_DATA = join(import.meta.dirname, "..", ".e2e-data");
export const PORTS = { demo: 3107, localMissing: 3108, unsupported: 3109 } as const;
export const urlFor = (port: number, path: string): string => `http://127.0.0.1:${port}${path}`;
