import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PEOPLE_PATH = path.resolve(__dirname, "../../data/people.json");

export const MAX_ORG_DEPTH = 10;
export const MAX_TEAM_RESULTS = 20;
export const ALLOWED_ORG_QUERIES = [
  "my_manager",
  "my_team",
  "my_direct_reports",
  "my_reporting_chain"
];

export class OrgError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/**
 * Validates the org graph:
 * - non-empty array
 * - no duplicate ids
 * - exactly one root (manager_id === null)
 * - every non-null manager_id exists
 * - no cycles
 */
export function validateOrgGraph(people) {
  if (!Array.isArray(people) || people.length === 0) {
    throw new Error("Invalid org graph: people.json must be a non-empty array.");
  }

  const byId = new Map();
  let rootCount = 0;

  for (const person of people) {
    if (!person || typeof person.id !== "string" || !person.id.trim()) {
      throw new Error("Invalid org graph: every person must have a non-empty string id.");
    }
    if (byId.has(person.id)) {
      throw new Error(`Invalid org graph: duplicate id '${person.id}'.`);
    }
    byId.set(person.id, person);
    if (person.manager_id === null) {
      rootCount += 1;
    }
  }

  if (rootCount !== 1) {
    throw new Error(`Invalid org graph: expected exactly 1 root, found ${rootCount}.`);
  }

  for (const person of people) {
    if (person.manager_id !== null && !byId.has(person.manager_id)) {
      throw new Error(
        `Invalid org graph: person '${person.id}' references missing manager_id '${person.manager_id}'.`
      );
    }
  }

  // Cycle detection across all nodes
  for (const person of people) {
    const visited = new Set([person.id]);
    let curr = person;
    while (curr.manager_id !== null) {
      if (visited.has(curr.manager_id)) {
        throw new Error(`Invalid org graph: cycle detected involving '${curr.manager_id}'.`);
      }
      visited.add(curr.manager_id);
      curr = byId.get(curr.manager_id);
    }
  }

  return byId;
}

/**
 * People Graph (lite) service.
 * Validates people.json at startup and enforces strict caller-scoped org queries.
 */
export function createOrgService({
  peoplePath = DEFAULT_PEOPLE_PATH,
  peopleData = null,
  skipValidation = false
} = {}) {
  const people =
    peopleData || JSON.parse(fs.readFileSync(peoplePath, "utf-8"));

  let byId;
  if (skipValidation) {
    byId = new Map(people.map((p) => [p.id, p]));
  } else {
    byId = validateOrgGraph(people);
  }

  return {
    getPersonById(id) {
      const p = byId.get(id);
      return p ? { ...p } : null;
    },

    hasDirectReports(id) {
      return people.some((p) => p.manager_id === id);
    },

    getOrgInfo(callerEmployeeId, input = {}) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new OrgError(400, "get_org_info input must be an object.");
      }

      const extraKeys = Object.keys(input).filter(
        (k) => k !== "query" && k !== "employee_id"
      );
      if (extraKeys.length > 0) {
        throw new OrgError(
          400,
          `Unexpected field(s) for get_org_info: ${extraKeys.join(", ")}`
        );
      }

      const { query } = input;
      if (typeof query !== "string" || !ALLOWED_ORG_QUERIES.includes(query)) {
        throw new OrgError(
          400,
          `query must be one of: ${ALLOWED_ORG_QUERIES.join(", ")}`
        );
      }

      const caller = byId.get(callerEmployeeId);
      if (!caller) {
        return { error: `Employee '${callerEmployeeId}' not found in org graph.` };
      }

      if (query === "my_manager") {
        const mgr = caller.manager_id ? byId.get(caller.manager_id) : null;
        return {
          query,
          manager: mgr
            ? { name: mgr.name, title: mgr.title, team: mgr.team }
            : null
        };
      }

      if (query === "my_team") {
        if (!caller.manager_id) {
          return { query, members: [] };
        }
        const members = [];
        for (const p of people) {
          if (p.id !== caller.id && p.manager_id === caller.manager_id) {
            members.push({ name: p.name, title: p.title });
            if (members.length >= MAX_TEAM_RESULTS) break;
          }
        }
        return { query, members };
      }

      if (query === "my_direct_reports") {
        const reports = people
          .filter((p) => p.manager_id === caller.id)
          .slice(0, MAX_TEAM_RESULTS)
          .map((p) => ({ name: p.name, title: p.title }));
        return { query, reports };
      }

      // my_reporting_chain: walk up manager_id with MAX_ORG_DEPTH = 10 cap
      const chain = [];
      const visited = new Set([caller.id]);
      let curr = caller;
      for (let depth = 0; depth < MAX_ORG_DEPTH && curr.manager_id; depth += 1) {
        if (visited.has(curr.manager_id)) {
          break;
        }
        const mgr = byId.get(curr.manager_id);
        if (!mgr) break;
        visited.add(mgr.id);
        chain.push({ name: mgr.name, title: mgr.title });
        curr = mgr;
      }
      return { query, chain };
    }
  };
}
