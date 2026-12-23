# AidLens

Paste a college financial aid letter and see what it will cost you, loans included.

Live demo: https://rishabhcli.github.io/aidlens/

## Why

Aid letters call almost everything an award. Loans sit in the same table as grants, and some letters list only tuition and housing, so the amount you owe looks smaller than the real bill. In a review of 522 aid offers from 176 colleges, the GAO estimated that 91% of colleges either leave out the net price or understate it ([GAO-23-104708](https://www.gao.gov/products/gao-23-104708), 2022).

## What it does

1. Reads the letter. A language model turns pasted text into cost and aid line items. If the call fails or returns something that doesn't validate, a rule-based parser takes over, and the page shows which one ran.
2. Labels each line as a grant, scholarship, work-study, or a subsidized, unsubsidized, Parent PLUS or private loan. You can change any label before the math runs.
3. Does the math in plain code:
   - net price: full cost of attendance minus grants and scholarships only
   - cash gap after aid
   - federal loan balance at graduation, with in-school interest and origination fees
   - monthly payments under the standard plan and the Repayment Assistance Plan (RAP)
   - a seeded simulation of earnings for your school and major from College Scorecard data, and the share of outcomes where payments take more than 10% of income
4. Flags common problems: Parent PLUS counted as aid, missing housing or books, work-study treated as guaranteed.
5. Compares up to three letters side by side.

The model only reads text. It never does arithmetic, and every extracted number is shown for review first.

## Run it

No build step and no dependencies.

```
python3 -m http.server 8765     # then open http://localhost:8765/
node --test                     # engine and parser tests
```

Sample letters in `samples/` are synthetic and work without a key, using saved model output. To extract your own letter, paste an API key for any OpenAI-compatible endpoint (default: ASI:One `asi1-mini`). The key stays in your browser's session storage.

## Layout

- `engine/`: aid classification, loan math, simulation, data loading, rule-based parser
- `data/`: federal loan rates and fees, RAP terms, College Scorecard field-of-study earnings. Each file records its source URL and retrieval date.
- `web/`, `index.html`: the static app
- `samples/`: synthetic letters, expected output and saved model output
- `scripts/`: data build and sample extraction

## Limits

AidLens gives estimates, not financial advice. Scorecard earnings are medians for past graduates of a program, and they leave out students who did not receive federal aid. Private loan terms vary by lender, so the app only flags them. Assumptions are listed on the results page.

## License

MIT
