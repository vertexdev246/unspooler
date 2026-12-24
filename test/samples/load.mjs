/** the site's examples with their code, for the tests */
import fs from "node:fs";
import { SAMPLES } from "../../web/samples.js";

export const siteSamples = Object.fromEntries(
  Object.entries(SAMPLES).map(([id, s]) => [id, { ...s, code: fs.readFileSync(new URL(`../../web/samples/${id}.js`, import.meta.url), "utf8") }]),
);
