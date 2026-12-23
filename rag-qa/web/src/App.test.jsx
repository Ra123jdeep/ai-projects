import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App.jsx";

function mockFetchSequence(handlers) {
  globalThis.fetch = vi.fn(async (url, options) => {
    for (const handler of handlers) {
      if (handler.match(url, options)) {
        return {
          ok: handler.ok ?? true,
          status: handler.status ?? 200,
          json: async () => handler.body
        };
      }
    }
    throw new Error(`Unexpected fetch to ${url}`);
  });
}

describe("HR Policy Assistant UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: false, rag_service: { ok: true } }
      },
      {
        match: (url) => url.endsWith("/employees"),
        body: {
          employees: [
            { employee_id: "emp-001", name: "Asha Rao", department: "Engineering" },
            { employee_id: "emp-002", name: "Rohan Mehta", department: "Design" },
            { employee_id: "emp-003", name: "Priya Nair", department: "Operations" }
          ]
        }
      }
    ]);
  });

  it("renders user and assistant messages as plain text", async () => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: false, rag_service: { ok: true } }
      },
      {
        match: (url) => url.endsWith("/employees"),
        body: { employees: [{ employee_id: "emp-001", name: "Asha Rao" }] }
      },
      {
        match: (url) => url.endsWith("/chat"),
        body: {
          answer: "Employees get 24 days of annual leave. <script>alert(1)</script>",
          sources: [],
          tool_calls: [],
          offline: false
        }
      }
    ]);

    render(<App />);
    const input = screen.getByLabelText("Message");
    fireEvent.change(input, { target: { value: "How many annual leave days?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("How many annual leave days?")).toBeInTheDocument();
    expect(
      await screen.findByText("Employees get 24 days of annual leave. <script>alert(1)</script>")
    ).toBeInTheDocument();
  });

  it("renders source documents and tool calls under the assistant answer", async () => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: false, rag_service: { ok: true } }
      },
      {
        match: (url) => url.endsWith("/employees"),
        body: { employees: [{ employee_id: "emp-001", name: "Asha Rao" }] }
      },
      {
        match: (url) => url.endsWith("/chat"),
        body: {
          answer: "Home office allowance is 25,000 rupees.",
          sources: [
            {
              doc_id: "remote_work.txt",
              chunk_id: 0,
              text: "The company provides a one-time home office allowance of 25,000 rupees."
            }
          ],
          tool_calls: [{ name: "search_policies", input: { query: "home office" }, output: {} }],
          offline: false
        }
      }
    ]);

    render(<App />);
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "What is the home office allowance?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("search_policies")).toBeInTheDocument();
    expect(screen.getByText("remote_work.txt")).toBeInTheDocument();
    expect(
      screen.getByText(/The company provides a one-time home office allowance/)
    ).toBeInTheDocument();
  });

  it("shows claim confirmation card from server tool output and wires Confirm/Cancel", async () => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: false, rag_service: { ok: true } }
      },
      {
        match: (url) => url.endsWith("/employees"),
        body: { employees: [{ employee_id: "emp-001", name: "Asha Rao" }] }
      },
      {
        match: (url) => url.endsWith("/chat"),
        body: {
          // Model reply text has a wrong number (99999); card must use server draft (3200).
          answer: "I drafted a claim for 99999 rupees.",
          sources: [],
          tool_calls: [
            {
              name: "draft_expense_claim",
              input: {},
              output: {
                claim_id: "clm-1234",
                employee_id: "emp-001",
                amount: 3200,
                category: "travel",
                description: "Hotel stay in Pune",
                status: "draft"
              }
            }
          ],
          offline: false
        }
      },
      {
        match: (url) => url.endsWith("/claims/clm-1234/confirm"),
        body: {
          claim: {
            claim_id: "clm-1234",
            employee_id: "emp-001",
            amount: 3200,
            category: "travel",
            description: "Hotel stay in Pune",
            status: "submitted"
          }
        }
      }
    ]);

    render(<App />);
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Draft a claim of 3200 rupees for hotel" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const card = await screen.findByTestId("claim-card-clm-1234");
    expect(card).toHaveTextContent("3200 rupees");
    expect(card).toHaveTextContent("travel");
    expect(card).toHaveTextContent("Hotel stay in Pune");
    expect(card).toHaveTextContent("draft");

    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => {
      expect(screen.getByTestId("claim-card-clm-1234")).toHaveTextContent("submitted");
    });
  });

  it("renders offline mode, RAG unavailable, and API error states", async () => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: true, rag_service: { ok: false } }
      },
      {
        match: (url) => url.endsWith("/employees"),
        body: { employees: [{ employee_id: "emp-001", name: "Asha Rao" }] }
      },
      {
        match: (url) => url.endsWith("/chat"),
        ok: false,
        status: 400,
        body: { error: "message must be at most 1000 characters." }
      }
    ]);

    render(<App />);
    expect(await screen.findByText(/Offline mode is active/i)).toBeInTheDocument();
    expect(await screen.findByText(/RAG service is currently unavailable/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "message must be at most 1000 characters."
    );
  });
});
