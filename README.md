# Precedent

**An accounts-payable agent that has to earn the right to stop asking.**

Every AP team has someone who just knows: that freight vendor may add fuel up to 5%, those gas cylinders carry a refundable deposit, that packaging rate moves with the kraft index. The knowledge lives in their head, so every invoice that does not match its order waits for them.

Precedent treats each decision that person makes as case law. It stores the ruling in [Hindsight](https://github.com/vectorize-io/hindsight), recalls it when a similar exception turns up, and gains autonomy one ruling at a time:

| Rulings that reach the case | What the agent does |
|---|---|
| None | Asks, and says why |
| One | Drafts the same decision for one-click confirmation |
| Two or more, all agreeing | Settles it alone and cites them |
| You overturn it | Retires the rulings it relied on, reopens what it settled on them that week, and goes back to drafting |

![The agent settling a short delivery by citing two earlier rulings](docs/settled-alone.png)

## Does it improve?

`npm run replay` runs the same four weeks of invoices with memory off, then on. This run used self-hosted Hindsight and a 4B local model (`qwen3:4b-instruct`):

| Week | Exceptions | Memory off: asked | Memory on: asked | drafted | settled alone |
|---|---|---|---|---|---|
| 1 | 6 | 6 | 6 | 0 | 0 |
| 2 | 8 | 8 | 2 | 6 | 0 |
| 3 | 8 | 8 | 4 | 1 | 3 |
| 4 | 8 | 8 | 1 | 1 | 6 |

Counts are taken at the end of each week. Two of the invoices it settled in week 4 were wrong: a vendor had moved to a fixed-rate contract and nobody had told it. The scripted controller overturned one, and the agent pulled the other back itself and drafted a hold. So one wrong call remains in the last column. The data is synthetic and small, so read this as a demonstration of the mechanism, not a benchmark. A different model will shift the numbers slightly.

## How Hindsight is used

Hindsight is the only place anything learned is stored. Press **Restart desk, keep memory** and the app forgets every case, then handles week 1 from what the bank knows.

- **Retain** ([src/memory.ts](src/memory.ts)). Each ruling is one document, kept word for word (`retainExtractionMode: "chunks"`) with its limits, tagged by vendor and exception. The document id comes from the invoice, so a repeat updates the ruling and never counts as a second vote.
- **Recall**. A new exception recalls rulings for that vendor and exception kind. Those are binding. If there are none, it recalls other vendors' rulings, shown to the person as background and never acted on.
- **Overruling**. Retaining the same document id with `overruledBy` set replaces the old version. The ruling stays readable in memory, marked as dead.
- **Reflect**. The vendor brief asks Hindsight to sum up how a vendor's exceptions have been treated and what changed.
- **The agent cannot cite itself**. Its own actions are retained under `source:agent`, and precedent recall only reads `source:controller`. Without that split, one wrong call would become evidence for the next.

## The model never approves a payment

![Architecture](docs/architecture.png)

The LLM has two small jobs:

1. When you type a ruling, it turns the sentence into limits ("up to 5% until 31 December") that you can see and correct before saving. Numbers that are not in your sentence are dropped, and a plain-text reader runs alongside it. The stricter reading wins.
2. When a new case arrives, it says which precedents are about the same cause ("HSD price adjustment" is a diesel surcharge, weekend detention is not). It can only remove precedents from consideration.

Everything else is ordinary code in [src/decide.ts](src/decide.ts). If the model or Hindsight is unreachable, the agent asks a person. Changed bank details, duplicates and invoices with several exceptions always go to a person, and it never settles more than ₹50,000 in question alone.

## Run it

Needs Node 22.18 or newer. There is no build step.

```bash
npm install
cp .env.example .env
npm start            # http://localhost:3000
```

**Hosted:** put a [Hindsight Cloud](https://ui.hindsight.vectorize.io) key and a [Groq](https://console.groq.com) key in `.env`.

**All local, no keys:** install [Ollama](https://ollama.com), then:

```bash
ollama pull qwen3:4b-instruct && ollama pull nomic-embed-text
docker compose up -d
```

and set this in `.env`:

```
HINDSIGHT_URL=http://localhost:8899
HINDSIGHT_OBSERVATIONS=false
LLM_BASE_URL=http://localhost:11434/v1
LLM_API_KEY=ollama
LLM_MODEL=qwen3:4b-instruct
```

The Hindsight control panel is then at http://localhost:9999, where you can read the stored rulings.

```bash
npm test             # decision rules, limits, overruling, failure cases
npm run replay       # the table above, against your own Hindsight
npm run typecheck
```

To deploy, point Render at this repository. [render.yaml](render.yaml) asks for the two keys.

## Try this

1. Open week 1 and rule on Deccan Roadlines in your own words. Watch the limits fill in.
2. Let the scripted controller answer the rest, then open weeks 2 and 3.
3. In week 3, look at Musi Industrial Gases. The deposit clears. The invoice with a new bank account does not.
4. In week 4, overturn Sri Lakshmi Kraft Packaging and watch its other invoice come back.
5. Restart the desk, keep the memory, and open week 1 again.

## Code map

| File | Job |
|---|---|
| `src/exceptions.ts` | Matches an invoice against order, receipt and vendor master |
| `src/memory.ts` | Every Hindsight call |
| `src/scope.ts` | Reads limits and checks whether a ruling reaches a case |
| `src/llm.ts` | The two model questions, with fallbacks |
| `src/decide.ts` | Ask, draft or act |
| `src/desk.ts` | Runs weeks, saves rulings, reopens cases after an overrule |
| `data/scenario.ts` | Synthetic vendors, orders, invoices and controller answers |

## Limits

- The desk is held in memory per browser, with no login. A real deployment needs accounts and an approval trail in the ERP.
- Invoices arrive structured. Reading PDFs is out of scope.
- Recall is capped by a token budget. A vendor with hundreds of rulings on one exception kind could have a conflicting ruling fall outside it.
- Hindsight is the only copy of the rulings, so back up the bank.

MIT licensed.
