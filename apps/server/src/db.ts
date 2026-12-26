import { createDb } from "@track0/db";

import { ENV } from "./env.server";

export const db = createDb(ENV);
