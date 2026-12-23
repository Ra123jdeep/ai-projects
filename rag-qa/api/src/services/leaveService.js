import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_EMPLOYEES_PATH = path.resolve(__dirname, "../../data/employees.json");

/**
 * Reads synthetic employee leave balances from a local JSON file.
 */
export function createLeaveService({ employeesPath = DEFAULT_EMPLOYEES_PATH } = {}) {
  function loadEmployees() {
    const raw = fs.readFileSync(employeesPath, "utf-8");
    return JSON.parse(raw);
  }

  return {
    listEmployees() {
      return loadEmployees().map(({ employee_id, name, department }) => ({
        employee_id,
        name,
        department
      }));
    },

    getLeaveBalance(employeeId) {
      if (!employeeId || typeof employeeId !== "string") {
        throw new Error("employee_id must be a non-empty string");
      }

      const employees = loadEmployees();
      const match = employees.find((emp) => emp.employee_id === employeeId.trim());
      if (!match) {
        return { error: `Employee '${employeeId}' not found.` };
      }

      return {
        employee_id: match.employee_id,
        name: match.name,
        department: match.department,
        annual_leave_days: match.annual_leave_days,
        sick_leave_days: match.sick_leave_days
      };
    }
  };
}
