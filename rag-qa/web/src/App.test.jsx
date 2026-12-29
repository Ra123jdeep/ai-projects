import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App, { EXAMPLE_QUESTIONS } from "./App.jsx";

function mockFetchSequence(handlers) {
  globalThis.fetch = vi.fn(async (url, options) => {
    for (const handler of handlers) {
      if (handler.match(url, options)) {
        if (handler.networkError) {
          throw new Error("Network failure");
        }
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

function baseHandlers(extra = [], healthBody = { status: "ok", offline: true, provider: "offline-router", rag_service: { ok: true } }) {
  return [
    {
      match: (url) => url.endsWith("/health"),
      body: healthBody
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
    },
    ...extra
  ];
}

describe("HR Policy Assistant UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders empty state, mode badge, and clickable example questions", async () => {
    mockFetchSequence(
      baseHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "The home office allowance is 25,000 rupees.",
            sources: [
              {
                doc_id: "remote_work.txt",
                chunk_id: 0,
                text: "The company provides a one-time home office allowance of 25,000 rupees."
              }
            ],
            tool_calls: [{ name: "search_policies", input: { query: "home office" }, output: {} }],
            offline: true
          }
        }
      ])
    );

    render(<App />);

    expect(await screen.findByTestId("mode-badge")).toHaveTextContent("Offline keyword router");
    expect(screen.getByText(/Welcome to the HR Policy Assistant/i)).toBeInTheDocument();

    const exampleButtons = screen.getAllByRole("button", { name: EXAMPLE_QUESTIONS[0] });
    fireEvent.click(exampleButtons[0]);

    expect(await screen.findByText("The home office allowance is 25,000 rupees.")).toBeInTheDocument();
    expect(screen.getByText("search_policies")).toBeInTheDocument();
    expect(screen.getByText("Sources (1)")).toBeInTheDocument();
  });

  it("hides sources and shows 'No matching policy found' when answer is 'I don't know.'", async () => {
    mockFetchSequence(
      baseHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "I don't know.",
            sources: [{ doc_id: "remote_work.txt", chunk_id: 0, text: "Irrelevant chunk" }],
            tool_calls: [{ name: "search_policies", input: { query: "dental" }, output: {} }],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Does the company cover dental braces?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("I don't know.")).toBeInTheDocument();
    expect(screen.getByText("No matching policy found")).toBeInTheDocument();
    expect(screen.queryByText(/Sources \(/)).not.toBeInTheDocument();
  });

  it("renders claim card from server tool output and disables buttons after Confirm", async () => {
    mockFetchSequence(
      baseHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            // Bogus number in model reply text; card must use server draft (3200).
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
      ], { status: "ok", offline: false, provider: "gemini:gemini-2.5-flash", rag_service: { ok: true } })
    );

    render(<App />);
    expect(await screen.findByTestId("mode-badge")).toHaveTextContent("gemini:gemini-2.5-flash");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Draft a claim of 3200 rupees for hotel" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const card = await screen.findByTestId("claim-card-clm-1234");
    expect(card).toHaveTextContent("3200 rupees");
    expect(card).toHaveTextContent("travel");
    expect(card).toHaveTextContent("Hotel stay in Pune");
    expect(card).toHaveTextContent("Draft");

    const confirmBtn = screen.getByRole("button", { name: "Confirm" });
    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByTestId("claim-card-clm-1234")).toHaveTextContent("Submitted");
    });
    expect(confirmBtn).toBeDisabled();
    expect(cancelBtn).toBeDisabled();
  });

  it("shows friendly error messages for API down, RAG down, and rate limits", async () => {
    mockFetchSequence(
      baseHandlers(
        [
          {
            match: (url) => url.endsWith("/chat"),
            ok: false,
            status: 429,
            body: { error: "RESOURCE_EXHAUSTED raw internal error" }
          }
        ],
        { status: "ok", offline: true, provider: "offline-router", rag_service: { ok: false } }
      )
    );

    render(<App />);
    expect(
      await screen.findByText(/Policy search \(RAG service\) is currently unavailable/i)
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The AI model is busy. Please try again in a moment.");
    expect(alert).not.toHaveTextContent("RESOURCE_EXHAUSTED");
  });

  it("updates character counter and blocks sending over 1000 characters", async () => {
    mockFetchSequence(baseHandlers());

    render(<App />);
    const input = screen.getByLabelText("Message");
    const counter = screen.getByTestId("char-counter");
    expect(counter).toHaveTextContent("0 / 1000");

    fireEvent.change(input, { target: { value: "a".repeat(1001) } });
    expect(counter).toHaveTextContent("1001 / 1000");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("renders collapsed Agent trace panel with server args, summary, and duration", async () => {
    mockFetchSequence(
      baseHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "Asha Rao (emp-001) has 16 days of annual leave.",
            sources: [],
            tool_calls: [{ name: "get_leave_balance", input: { employee_id: "emp-001" }, output: {} }],
            trace: [
              {
                step: 1,
                tool: "get_leave_balance",
                args: { employee_id: "emp-001" },
                summary: "16 annual / 10 sick days for emp-001",
                duration_ms: 4
              }
            ],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "How much leave do I have?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const summaryEl = await screen.findByText("Agent trace (1)");
    expect(summaryEl.closest("details")).not.toHaveAttribute("open");

    fireEvent.click(summaryEl);
    expect(screen.getByText(/Step 1/)).toBeInTheDocument();
    expect(screen.getByText(/4 ms/)).toBeInTheDocument();
    expect(screen.getByText(/Args: \{"employee_id":"emp-001"\}/)).toBeInTheDocument();
    expect(screen.getByText(/Result: 16 annual \/ 10 sick days for emp-001/)).toBeInTheDocument();
    expect(screen.queryByText(/model asked:/)).not.toBeInTheDocument();
  });

  it("shows model_asked vs server_used in Agent trace only when employee_id was overridden", async () => {
    mockFetchSequence(
      baseHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "Asha Rao (emp-001) has 16 days of annual leave.",
            sources: [],
            tool_calls: [{ name: "get_leave_balance", input: { employee_id: "emp-001" }, output: {} }],
            trace: [
              {
                step: 1,
                tool: "get_leave_balance",
                args: { employee_id: "emp-001" },
                employee_id_override: { model_asked: "emp-002", server_used: "emp-001" },
                summary: "16 annual / 10 sick days for emp-001",
                duration_ms: 3
              }
            ],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Check emp-002 leave" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const summaryEl = await screen.findByText("Agent trace (1)");
    fireEvent.click(summaryEl);
    expect(
      screen.getByText("model asked: emp-002, server used: emp-001")
    ).toBeInTheDocument();
  });
});
