"use strict";
/*
 * Loads the bundled embedding library into the background page.
 * A worker cannot reliably import other files packaged in the extension.
 */
import { env, pipeline } from "./vendor/transformers.js";

globalThis.__lumiEmbed = { env, pipeline };
