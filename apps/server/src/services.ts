import { createAuth } from "@track0/auth";
import { createDb } from "@track0/db";
import { createMailer } from "@track0/email";

import { ENV } from "./env.server";

export const db = createDb(ENV);
export const mailer = createMailer(ENV);
export const auth = createAuth(ENV, db, mailer);
