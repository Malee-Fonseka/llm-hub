import { v7 as uuidv7 } from "uuid";
import type { IdGen } from "../services/ports.js";

export const uuidV7IdGen: IdGen = {
  newId: () => uuidv7(),
};
