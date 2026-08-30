# Product workflow

The classroom reality Samajh is built around. Timings are the teacher's, not
the software's.

## Before class (~2 minutes, once)

1. Sign in with a teacher account created by the local administrator.
2. Create or select a class.
3. Grade 5 → *Adding fractions with unlike denominators*.
4. Select template `grade5-fractions-unlike-v1`.
5. Choose how many tickets to print.
6. Print. Two A5 tickets per A4 sheet, browser print dialog, no PDF library.

Each printed ticket carries a dark outer border, four corner markers, a QR
code, an anonymous ticket ID, an optional seat-number box, the class
identifier, and three questions. **No name field.**

## During class

Samajh does nothing. The teacher teaches.

## End of lesson (~5 minutes)

One ticket per student. Students answer:

| # | Question | Exposes |
| --- | --- | --- |
| q1 | `1/2 + 1/4 = ?` | Direct component addition (`2/6`) |
| q2 | `2/3 + 1/6 = ?` | Whether conversion is understood when one denominator already divides the other |
| q3 | *Ali says `1/3 + 1/4 = 2/7`. Is Ali correct? Explain.* | Whether the student can *recognise* the error, not just avoid it |

q3 matters most. A student can get q1 right by imitation and still not
understand why. Asking them to judge someone else's work separates procedure
from concept.

## After collection (~2 minutes of scanning)

Teacher opens the scanner and picks **Single** or **Batch** (2–5 tickets per
frame).

From the session page, **Open phone scanner** shows a session-bound QR and LAN
URL. A phone camera needs trusted private HTTPS; when that is not configured,
the same panel provides a photo/file upload fallback that uses the identical
backend pipeline.

There is no shutter button. The camera captures when the paper is fully
visible, large enough, sharp, well-lit, stable, non-overlapping, and not
already captured. The teacher's loop is:

```
show paper → hold steady → (auto-captured) → remove paper → show next
```

On failure the instruction is specific and actionable, in English or Urdu:
"Move closer", "Show all four corners", «روشنی بڑھائیں», "Separate the papers".

Batch mode refuses the whole frame if *any* ticket fails, and says which one.
Capturing four good tickets and one cut-off one silently is worse than
capturing nothing.

## Processing (background)

Scanning continues while earlier tickets process. Per ticket: detect →
straighten → decode QR → identify template → crop regions → transcribe each
crop → apply deterministic rules → compute combined confidence → store.

Anything uncertain becomes `NEEDS_TEACHER_REVIEW` rather than a guess.

## Review (~1 minute)

The radar shows confirmed misconception shares. The review queue presents
uncertain items with large buttons. The teacher can:

- open the evidence crop behind any conclusion,
- see the original unmodified ticket,
- change a category,
- mark unreadable,
- exclude an invalid ticket.

Radar percentages update immediately on every correction.

## Reteach (5 minutes, next lesson)

After the teacher confirms the radar, Samajh generates a structured Urdu plan
for the dominant misconception: objective, explanation, analogy, board example,
two questions to ask, one final check question with its expected answer —
sections totalling ~300 seconds.

If the model is unavailable, a clearly-labelled deterministic fallback plan is
shown instead. It is never presented as model-generated.

## Total teacher cost

Roughly **10 minutes**: 2 to print, 5 of class time, ~2 to scan, ~1 to review.
The PRD's objective was to cut exit-ticket analysis from hours to under five
minutes of *teacher attention*; scanning and review are what count against that
budget, since processing runs unattended.
