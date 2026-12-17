---
title: "LLM Fundamentals"
summary: "Understand how large language models work well enough to predict their behaviour: tokens, context windows, embeddings, the transformer, training stages, sampling, hallucination, model choice, and the classic ML vocabulary every AI engineer is expected to know."
level: Beginner
tags: [ai, llm, tokens, embeddings, transformer, sampling, machine-learning]
---

## What you will learn

By the end of this lesson you will be able to:

- Explain what an LLM is, and what it is not, in plain words.
- Count tokens with `tiktoken` and estimate cost and latency from the count.
- Describe a context window, what fills it, and why long context is not free.
- Compute cosine similarity between embeddings and say how embedding models differ from generation models.
- Sketch the transformer: attention, Q/K/V, layers, decoder-only.
- Explain the four training stages, the sampling knobs, why models hallucinate, and how to pick a model.
- Use the classic ML vocabulary: supervised learning, overfitting, train/validation/test, loss.

This is lesson 2 of the path. The previous lesson, [the AI developer roadmap](/learn/ai/ai-developer-roadmap), gave you the map. The next lesson, [prompt and context engineering](/learn/ai/prompt-and-context-engineering), turns this mental model into practical technique.

### The running example

We use one domain all through the lesson: a support assistant for an online store called **Brightcart**. Customers ask about orders, returns, and shipping. Each concept below is tied to a small Brightcart question.

## What an LLM actually is

**Analogy first.** Think of the autocomplete on your phone. It guesses your next word. An LLM does the same thing, but it has read a huge amount of text and looks at thousands of words of context instead of two.

**The definition.** A **large language model (LLM)** is a function. It takes a sequence of tokens (small pieces of text) and returns a probability for every possible next token. Chat, code generation, and summaries are all built by calling that function in a loop.

Tiny example, in plain text:

```text
Input:   "Our return window is 30"
Model:   " days" 92%   " day" 4%   " business" 2%   ... (thousands of others)
```

A sampler picks one token (usually a likely one), adds it to the text, and asks again.

```mermaid
flowchart LR
    A["Prompt tokens"] --> B["Model forward pass"]
    B --> C["Probability for every<br/>possible next token"]
    C --> D["Sampling picks one token"]
    D --> E["Append token"]
    E --> F{"Stop token or<br/>max tokens?"}
    F -- "no" --> B
    F -- "yes" --> G["Return text"]
```

Three consequences follow. You will use them in every later lesson.

- **Plausible, not verified.** The model was trained to predict likely text. Truth is a by-product, and an imperfect one.
- **No memory between calls.** A "conversation" is your app re-sending the history each time.
- **Frozen weights.** The model does not learn from your prompts. Your prompt steers it; it does not change it.

### Beliefs versus reality

| Common belief | Reality | Brightcart example |
| --- | --- | --- |
| "It looks things up." | It has no database. Facts are squeezed into its weights. | It may invent a refund window instead of looking one up. |
| "It learns from our chats." | Weights are frozen. | A customer's name is forgotten on the next call unless you resend it. |
| "It is deterministic." | It is probabilistic, even at temperature 0. | The same question can give two slightly different replies. |
| "Bigger is always better." | Bigger is usually more capable, but slower and costlier. | A small model is enough for "where is my order?". |

**In short:** an LLM predicts the next token from the tokens so far, one step at a time, with frozen weights and no memory.

## Tokens and tokenizers

**Analogy.** Imagine reading with Lego bricks instead of letters. Common words are one big brick (`the`). Rare words are built from several small bricks (`un` + `believ` + `able`). The model only ever sees bricks.

**The definition.** A **token** is one piece of text from a fixed vocabulary of roughly 30,000 to 250,000 entries. A **tokenizer** is the program that cuts text into tokens and maps each to a number.

Tiny example:

```text
Text:    "unbelievable"
Tokens:  "un" | "believ" | "able"        (3 tokens)
Numbers: [403, 17924, 481]                (illustrative ids)
```

Because the model never sees letters, "how many r's in strawberry?" is a hard question for it. Use code for letter tasks.

### Why subwords?

| Choice | Vocabulary size | Sequence length | Problem |
| --- | --- | --- | --- |
| Whole words | Huge | Short | Unknown words (names, typos, other languages) |
| Single characters | Tiny | Very long | Attention cost grows with length |
| Subwords | Medium | Medium | The compromise almost every model picks |

### Byte-pair encoding (BPE) in four steps

Most tokenizers use BPE. It is trained once, before the LLM, on a text corpus.

1. Start with single bytes or characters as the vocabulary.
2. Find the pair of neighbouring symbols that occurs most often.
3. Merge that pair into one new symbol.
4. Repeat until the vocabulary reaches the target size.

A numeric walk-through on the toy corpus `low low low lower`:

```text
Start:        l o w   l o w   l o w   l o w e r
Step 1:       most common pair is (l, o) -> merge into "lo"
              lo w   lo w   lo w   lo w e r
Step 2:       most common pair is (lo, w) -> merge into "low"
              low   low   low   low e r
Result:       "low" is now one token; "lower" = "low" + "e" + "r"
```

Real tokenizers do this for tens of thousands of merges. Two details matter. First, a leading space is usually part of the token, so ` the` and `the` differ. Second, **every model family has its own tokenizer**, so counts from one provider are only estimates for another.

### Counting tokens with tiktoken

`tiktoken` is OpenAI's open-source tokenizer. Install it with `pip install tiktoken`. Start with the smallest possible example.

```python
import tiktoken

enc = tiktoken.get_encoding("o200k_base")   # encoding used by recent OpenAI models
tokens = enc.encode("Where is my order?")
print(len(tokens), tokens[:5])
print(enc.decode(tokens))                    # round-trips to the original text
```

`o200k_base` and `cl100k_base` are real encoding names. You can also call `tiktoken.encoding_for_model("gpt-4o")` to get the encoding for a model. Check the tiktoken README for which encoding matches your model.

Now look at the pieces, so you can see the bricks:

```python
pieces = [enc.decode([t]) for t in enc.encode("Brightcart unbelievable refund")]
print(pieces)
```

```text
Illustrative output:
['Bright', 'cart', ' unbel', 'iev', 'able', ' refund']
```

Finally, compare text types side by side:

```python
samples = {
    "english": "Where is my order? It was supposed to arrive yesterday.",
    "code": "def refund(order_id: int) -> bool:\n    return db.orders.refund(order_id)",
    "json": '{"customer_id": 12345, "status": "shipped", "items": [{"sku": "A1", "qty": 2}]}',
    "bengali": "আমার অর্ডারটি কোথায়? এটি গতকাল পৌঁছানোর কথা ছিল।",
}
for name, text in samples.items():
    print(f"{name:8} chars={len(text):3} words={len(text.split()):2} tokens={len(enc.encode(text)):3}")
```

```text
Illustrative output (run it yourself; exact numbers depend on the encoding):
english  chars= 56 words=10 tokens= 13
code     chars= 76 words= 7 tokens= 24
json     chars= 82 words= 6 tokens= 31
bengali  chars= 45 words= 8 tokens= 30
```

Read the pattern, not the exact numbers. JSON has 6 "words" but costs more than twice the tokens of a 10-word English sentence. Bengali costs more than twice as many tokens as English for the same meaning.

### Rule of thumb, and where it breaks

For English prose, one token is about three quarters of a word, or about four characters. It is a planning number, not a law.

| Text type | Tokens per word (rough) | Why |
| --- | --- | --- |
| Plain English | About 1.3 | Common words are single tokens |
| Jargon-heavy text | 1.5 to 2 | Rare words split |
| Source code | Higher than prose | Symbols and identifiers split |
| JSON with long keys | High | Braces, quotes, repeated keys |
| Non-English scripts | Often 2 to 4 times English | Tokenizers were trained mostly on English |

If Brightcart serves Bengali customers, the same chat costs several times more tokens and fills the window faster. Newer tokenizers narrow the gap. Measure on your own data.

### Cost and latency: a numeric walk-through

Providers bill per token. Output tokens cost more than input tokens, and they dominate latency because they are generated one at a time. Input tokens are processed in parallel, so a long prompt mostly raises time-to-first-token and cost.

```python
def estimate_cost(input_tokens, output_tokens, in_price_per_m, out_price_per_m):
    return input_tokens / 1e6 * in_price_per_m + output_tokens / 1e6 * out_price_per_m

# Placeholder prices (1.0 in, 4.0 out per million). Look up real prices on the provider's page.
per_turn = estimate_cost(3_000, 250, 1.0, 4.0)
print(round(per_turn, 4), round(per_turn * 100_000))
```

```text
0.004 400      <- cost per turn, cost for 100,000 turns (in the placeholder currency)
```

Halve the prompt to 1,500 tokens and the same calculation gives 0.0025 per turn. At 100,000 turns that saving is real money. The same logic explains why routing easy questions to a small model pays off.

Two more cost items to remember. **Cached input** tokens can be much cheaper when a provider supports prompt caching (lesson 3). **Reasoning tokens** (hidden thinking) are billed as output even if you never see them.

### Token mistakes to avoid

- **Counting words, not tokens.** Fix: count with the right tokenizer and read the `usage` field of each response.
- **Assuming one tokenizer fits all.** Fix: leave a 10 to 20 percent safety margin when you count with a proxy.
- **Pretty-printed JSON everywhere.** Indentation costs tokens. Minify what the model does not need to read.
- **Truncated output.** If `max_tokens` is too low, JSON stops mid-way. Check the stop reason.

**In short:** you pay and wait per token, and prose, code, JSON, and non-English text all turn into different token counts.

## Context windows

**Analogy.** The context window is the model's desk. Anything on the desk can be used. Anything not on the desk does not exist for this call.

**The definition.** The **context window** is the maximum number of tokens the model can handle in one call. It covers both what you send and what it writes back.

What counts toward the window:

- System prompt and instructions.
- Tool definitions (JSON schemas cost tokens too).
- Conversation history you re-send.
- Retrieved documents and tool results.
- Attached images and files (converted to tokens).
- The model's output, including hidden reasoning.

### Input limit versus output limit

Many models publish two numbers: the total window, and a much smaller maximum output. Look both up in the provider's model page, because they change.

```text
input_tokens + output_tokens <= context_window
output_tokens                <= max_output_tokens
```

Numeric example. Window 200,000. You send 195,000 tokens. The reply can be at most about 5,000 tokens, even if the model's maximum output is larger.

### Lost in the middle

Models tend to use information at the start and end of a long prompt better than information buried in the middle. This is called "lost in the middle". Newer models are better at it, and results vary by model and task, so treat it as a design hint, not a law.

Bad versus good:

| Layout | Likely result |
| --- | --- |
| 80 pages pasted, question at the top, key rule on page 41 | Key rule is easy to miss |
| 3 relevant passages, key rule near the end, question last | Key rule is much more likely to be used |

Test it for your data with a "needle in a haystack" check: hide one fact in a long document and ask for it.

### KV cache intuition: why long context is not free

**Analogy.** A student keeps notes on everything said so far, so they do not re-read the whole lecture before each sentence. The notes take up desk space.

When the model reads a prompt, it computes a "key" and "value" vector for every token at every layer. It stores them in the **KV cache** so each new token can look back without recomputing. That gives four consequences:

1. **Memory grows with length.** A long prompt uses GPU memory, which limits how many requests one server can handle.
2. **Time to first token rises with prompt size.**
3. **Prompt caching reuses the KV cache** when the start of your prompt is identical to a recent request. Lesson 3 uses this for layout.
4. **Quality does not always rise with length.** More tokens means more noise to ignore.

```mermaid
flowchart TB
    A["System prompt + tools<br/>stable prefix"] --> B["Retrieved docs"]
    B --> C["Conversation history"]
    C --> D["Latest user message"]
    D --> E["Generated tokens<br/>each adds KV entries"]
    F["Prompt cache hit<br/>reuses the stable prefix"] -.-> A
```

Walk-through. Compare two Brightcart prompts. Prompt A is 1,000 tokens with the three relevant policy paragraphs. Prompt B is 100,000 tokens with the whole wiki. B costs about 100 times more input, responds slower, uses far more server memory, and is often less accurate.

**In short:** the window is the model's desk: everything on it counts, long context costs time and memory, and the middle gets used least.

## Embeddings

**Analogy.** Imagine a map where every sentence is a pin. "Where is my package?" and "Track my order" land close together. "Do you sell gift cards?" lands far away.

**The definition.** An **embedding** is a list of numbers (a **vector**) that represents the meaning of a text. Similar meanings get nearby vectors. Real embeddings have hundreds to thousands of dimensions instead of two.

Toy example with 2 dimensions:

```text
"track my order"        -> [0.9, 0.1]
"where is my package"   -> [0.8, 0.2]
"do you sell gift cards"-> [0.1, 0.9]
```

The first two vectors point the same way. The third points elsewhere.

### Cosine similarity

**Analogy.** Two people point at things. Cosine similarity asks whether they point in the same direction, ignoring how far their arms reach.

```text
cosine(a, b) = (a . b) / (|a| * |b|)       range: -1 (opposite) to 1 (same direction)
```

Numeric walk-through using the toy vectors above:

```text
a = [0.9, 0.1]    b = [0.8, 0.2]
a . b  = 0.9*0.8 + 0.1*0.2 = 0.74
|a|    = sqrt(0.81 + 0.01) = 0.906
|b|    = sqrt(0.64 + 0.04) = 0.825
cosine = 0.74 / (0.906 * 0.825) = 0.99      -> very similar

c = [0.1, 0.9]
a . c  = 0.09 + 0.09 = 0.18
cosine = 0.18 / (0.906 * 0.906) = 0.22      -> not similar
```

Here is the same maths in pure Python. It needs no libraries, so you can run it right now.

```python
import math

def cosine(a, b):
    dot = sum(x * y for x, y in zip(a, b))
    return dot / (math.sqrt(sum(x * x for x in a)) * math.sqrt(sum(y * y for y in b)))

print(round(cosine([0.9, 0.1], [0.8, 0.2]), 2))
print(round(cosine([0.9, 0.1], [0.1, 0.9]), 2))
```

```text
0.99
0.22
```

Caution: raw scores are not comparable across embedding models. A 0.6 can mean "very similar" in one model and "loosely related" in another. Rank within one model, and set thresholds using your own data.

### Embeddings on real text

This example runs locally with no API key. Install `pip install sentence-transformers numpy`. The first run downloads the `all-MiniLM-L6-v2` model, which has 384 dimensions.

```python
from sentence_transformers import SentenceTransformer

model = SentenceTransformer("all-MiniLM-L6-v2")
docs = [
    "Items may be returned within 30 days of delivery.",
    "Standard shipping takes 3 to 5 business days.",
    "Gift cards never expire and cannot be refunded.",
]
vecs = model.encode(docs, normalize_embeddings=True)   # unit-length vectors
print(vecs.shape)
```

```text
(3, 384)
```

Because the vectors have length 1, cosine similarity is just the dot product. Now search:

```python
import numpy as np

query = "How long do I have to send something back?"
q = model.encode(query, normalize_embeddings=True)
scores = vecs @ q                        # dot product of unit vectors = cosine
for s, d in sorted(zip(scores, docs), reverse=True):
    print(f"{s:.2f}  {d}")
```

```text
Illustrative output (exact scores vary by model version):
0.62  Items may be returned within 30 days of delivery.
0.17  Gift cards never expire and cannot be refunded.
0.12  Standard shipping takes 3 to 5 business days.
```

The query shares almost no words with the winner. "send something back" matches "returned". That is semantic search, the base of [RAG](/learn/ai/rag-retrieval-augmented-generation) and [vector databases](/learn/ai/vector-databases-and-pgvector).

A hosted provider call looks like this (OpenAI shown; check the embeddings docs for the current model name):

```python
import os
from openai import OpenAI

client = OpenAI()                                   # reads OPENAI_API_KEY
EMBED_MODEL = os.environ.get("EMBED_MODEL", "text-embedding-3-small")   # verify in the docs
resp = client.embeddings.create(model=EMBED_MODEL, input=["Track my order", "Return policy"])
print(len(resp.data), len(resp.data[0].embedding))
```

### Embedding models versus generation models

| Aspect | Embedding model | Generation model (LLM) |
| --- | --- | --- |
| Output | A fixed-size vector | Text, token by token |
| Use | Search, clustering, deduplication | Chat, writing, reasoning, code |
| Cost | Very cheap | Much more expensive |
| Deterministic | Yes, same input gives the same vector | Not by default |

Rules for production:

- **Never mix embedding models in one index.** Vectors from different models live in different spaces. Changing the model means re-embedding everything.
- **Store the model name** next to every vector.
- **Chunk well.** One vector for a 20-page document blurs everything together.
- **Read the model card.** Some models want prefixes like `query:` and `passage:`.

**In short:** embeddings turn meaning into vectors, and cosine similarity measures how close two meanings are.

## The transformer

**Analogy.** A group of friends reads a sentence together. Each friend asks all the others, "who is most useful for understanding my word?" and blends their answers. That is attention.

**The definition.** The **transformer** (from the 2017 paper "Attention Is All You Need") is the architecture behind almost every modern LLM. Its core is **attention**: each token looks at the other tokens and decides how much each one matters.

Example sentence: "The courier left the parcel at the door because **it** was raining." To interpret "it", the model has to look at "raining" and not at "parcel". Attention does that look-up.

### Q, K, V intuition

**Analogy.** A library. Your **query** is the question in your head. Each book's spine label is its **key**. The book's contents are its **value**. You skim the labels, decide how relevant each is, and blend the contents of the best matches.

- **Query (Q):** what this token is looking for.
- **Key (K):** how this token can be found.
- **Value (V):** what this token hands over if picked.

Steps for one token:

1. Compare its query with every key (a dot product) to get scores.
2. Turn the scores into weights that sum to 1 (a **softmax**).
3. Take the weighted sum of the values.

A tiny numeric walk-through with three tokens:

```text
Scores for "it" against [courier, parcel, raining]: [1.0, 2.0, 3.0]
Softmax weights:                                     [0.09, 0.24, 0.67]
Result for "it": 9% courier + 24% parcel + 67% raining
```

The formula, for reference:

```text
attention(Q, K, V) = softmax(Q K^T / sqrt(d)) V
```

The model runs many attention **heads** in parallel. Each can specialise in a different relationship, such as grammar or what a pronoun refers to.

### Layers

A transformer stacks many identical **blocks**, from a dozen to over a hundred. Each block has three parts:

1. **Multi-head self-attention** mixes information across tokens.
2. **A feed-forward network** processes each token on its own and stores much of the learned knowledge.
3. **Residual connections and normalisation** keep training stable.

Early layers tend to capture local, surface patterns. Later layers capture more abstract relationships.

```mermaid
flowchart TB
    A["Input text"] --> B["Tokenizer"]
    B --> C["Token embeddings<br/>+ positional information"]
    C --> D["Block 1<br/>attention + feed-forward"]
    D --> E["Block 2"]
    E --> F["... N blocks ..."]
    F --> G["Score for every vocabulary token"]
    G --> H["Softmax: probabilities"]
    H --> I["Sampling picks next token"]
```

### Positional information

Attention alone ignores order, so "dog bites man" and "man bites dog" would look the same. Models add position information. Many modern models use **rotary position embeddings (RoPE)**, which encode how far apart tokens are. This is also why stretching a model to a longer context than it was trained on is hard, and why you should test long-context quality instead of assuming it.

### Decoder-only and the causal mask

Most LLMs are **decoder-only**. Each token may attend only to earlier tokens, enforced by a **causal mask**. That is what lets them generate left to right. Encoder-style models (BERT family) see both directions and are common for embeddings and classification.

Example: while reading "Where is my", the model cannot peek at the word "order" that comes next.

### Why transformers parallelise

| Phase | Parallel over tokens? | What limits it |
| --- | --- | --- |
| Training | Yes | Total compute, data, GPU memory |
| Prompt processing (prefill) | Yes | Prompt length, compute |
| Token generation (decode) | No, one at a time | Memory bandwidth, KV cache size |

Training and prompt reading are matrix multiplications over the whole sequence, which GPUs do well. Generation is sequential: token 101 needs token 100. That is why output length dominates latency.

**In short:** attention lets every token look at earlier tokens. Training is parallel, but generation is one token at a time.

## How a model gets built: four stages

**Analogy.** Think of a doctor. First they read every textbook (pretraining). Then they practise answering patient questions (instruction tuning). Then senior doctors rate their answers and they adjust their manner (preference tuning). Finally they learn to think through hard cases carefully (reasoning training).

```mermaid
flowchart LR
    A["Raw text corpus"] -->|"next-token prediction"| B["Base model<br/>knows a lot, not an assistant"]
    B -->|"supervised examples"| C["Instruction-tuned model<br/>follows instructions"]
    C -->|"RLHF or DPO<br/>preference pairs"| D["Chat model<br/>helpful, safer"]
    D -->|"RL on verifiable tasks"| E["Reasoning model<br/>thinks before answering"]
```

### 1. Pretraining

The model learns to predict the next token on a huge corpus. This is most of the compute. The result is a **base model**.

A base model is a brilliant autocompleter, not an assistant:

```text
Prompt to a base model:    "What is your return policy?"
Likely continuation:       "What is your shipping policy? What is your privacy policy?"
```

Pretraining is where knowledge, language, and code ability come from. It is also where the **knowledge cutoff** and many biases come from.

### 2. Instruction tuning (supervised fine-tuning, SFT)

The base model is trained further on curated pairs of instruction and good response. Now the same question gets an answer:

```text
Prompt:     "What is your return policy?"
Response:   "You can return items within 30 days of delivery."
```

This stage teaches the format of an assistant, including system, user, and assistant roles.

### 3. Preference tuning (RLHF and DPO)

An instruction-tuned model can still be rude, verbose, or unsafe. Preference tuning uses comparisons: given two answers, which is better?

- **RLHF (reinforcement learning from human feedback):** train a **reward model** to predict human preferences, then use reinforcement learning to push the LLM toward high-scoring answers.
- **DPO (direct preference optimisation):** skip the reward model and train directly on preference pairs with a simpler loss. It is simpler and more stable, and common for open-weight fine-tuning.

Effect: better tone, helpfulness, and refusals. Side effect: **sycophancy**, meaning agreeing with the user because agreement was rated highly. When a model confidently confirms your wrong premise, this is part of why.

### 4. Reasoning models

These models are further trained with reinforcement learning on problems with checkable answers (maths, code, logic). They produce a long hidden chain of thought before the final answer.

What that means for you:

- They are better on multi-step maths, planning, and debugging.
- They are slower and more expensive, because thinking tokens are billed as output.
- They need less prompt scaffolding. "Think step by step" is usually unnecessary (lesson 3).
- Providers expose a control, such as a reasoning-effort level or a thinking budget. Check the docs for the current parameter name.
- A visible reasoning summary is not a guaranteed faithful trace of why the model answered. Do not treat it as an audit log.

### Comparison of the stages

| Stage | Data | Main effect | Failure it leaves |
| --- | --- | --- | --- |
| Pretraining | Trillions of tokens of text and code | Knowledge, language, skills | Cutoff, hallucination, no instruction following |
| Instruction tuning | Curated prompt/response pairs | Follows instructions | Brittle on unusual formats |
| Preference tuning | Ranked response pairs | Tone, helpfulness, safety | Sycophancy, over-refusal |
| Reasoning training | Verifiable problems with RL | Multi-step problem solving | Cost, latency, overthinking simple tasks |

**In short:** pretraining gives knowledge, instruction tuning gives obedience, preference tuning gives polish, reasoning training gives step-by-step problem solving.

## Sampling: how the next token is chosen

**Analogy.** The model hands you a weighted lottery ticket for every possible next token. Sampling settings decide how adventurous you are when drawing.

Example distribution after "Our return window is 30":

```text
" days" 0.90   " day" 0.05   " business" 0.03   " minutes" 0.02
```

### Temperature

Temperature reshapes the distribution before the draw.

| Setting | Effect on the example | Use for |
| --- | --- | --- |
| Near 0 | " days" wins almost every time | Extraction, classification, code, policy answers |
| Around 1 | " day" or " business" sometimes win | Drafting, variety |
| Above 1 | " minutes" starts to appear | Brainstorming, with more errors |

Some reasoning models fix or ignore temperature. If the API rejects the parameter, that is expected. Read the model's documentation.

### Top-p and top-k

- **Top-k:** only consider the k most likely tokens. Example: k=2 keeps " days" and " day".
- **Top-p (nucleus sampling):** keep the smallest set of tokens whose probabilities add up to p. Example: p=0.93 keeps " days" (0.90) and " day" (0.05), since together they pass 0.93. When the model is unsure, the set grows by itself.

Advice: change temperature or top-p, not both. Their effects overlap. Not every hosted API offers top-k.

### Max tokens and stop sequences

- **Max tokens** caps output length. It guards cost and latency, and it causes truncation bugs. Always check the stop reason.
- **Stop sequences** end generation when a string appears. Example: stop at `"\n\nCustomer:"` so the model does not invent the next customer turn.

### Seeds and determinism limits

Some APIs offer a `seed`. Treat it as best effort. Model updates, GPU floating-point differences, and batching can flip a close choice between two tokens, and then the rest of the text diverges.

Design rule: never require byte-identical output. Parse and validate outputs, and pin model versions where you can.

Here is one call that uses the common knobs. Note that it sets no `temperature`: some current Claude models (the 5.x family) reject non-default sampling parameters with a 400 error, so rely on the defaults there and use `temperature` on APIs that accept it (OpenAI-compatible servers, local models).

```python
import os
import anthropic

client = anthropic.Anthropic()                          # reads ANTHROPIC_API_KEY
MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")

resp = client.messages.create(
    model=MODEL,
    max_tokens=300,                       # hard cap on output
    stop_sequences=["\n\nCustomer:"],
    system="You are Brightcart's support assistant. Be concise and accurate.",
    messages=[{"role": "user", "content": "How do I return an item?"}],
)
print(resp.content[0].text)
print(resp.stop_reason, resp.usage.input_tokens, resp.usage.output_tokens)
```

```text
Illustrative output:
You can return items within 30 days of delivery ... (reply text)
end_turn 28 41
```

`stop_reason` is `end_turn` for a normal finish, `max_tokens` if you were cut off, and `stop_sequence` if a stop string was hit.

### Settings at a glance

| Task | Temperature | Note |
| --- | --- | --- |
| Classification, routing | 0 to 0.2 | Validate output anyway |
| Policy-grounded support answers | 0 to 0.3 | Consistency beats flair |
| Code generation | 0 to 0.3 | Still run tests |
| Drafting emails | 0.3 to 0.7 | Some variety is fine |
| Brainstorming | 0.7 to 1.0 | Review output |

**In short:** use low temperature for factual work, set max tokens, and never rely on identical outputs.

## Hallucination: causes and mitigations

**Analogy.** A confident student who did not study still writes a fluent essay. It sounds right. It may be wrong.

**The definition.** A **hallucination** is fluent, confident output that is false or unsupported. It is not a rare glitch. It follows from how the model is built.

### Why it happens

1. **Objective mismatch.** Training rewards plausible text. "45 days" looks as plausible as "30 days".
2. **Compression.** Billions of facts are squeezed into weights. Rare facts are stored badly.
3. **No built-in "I don't know".** The model tends to answer anyway.
4. **Knowledge cutoff.** Recent facts are missing.
5. **Missing or conflicting context.** With no fact in the prompt, the model fills the gap from habit.
6. **Prompt pressure.** "Give me three reasons" produces three, even if only one exists.
7. **Long, noisy context.** Facts in the middle get overlooked.

Typical forms: invented numbers, fake citations and URLs, non-existent API functions, wrong arithmetic.

### Bad versus good on one question

| Setup | Customer: "Can I return a sale item after 45 days?" | Result |
| --- | --- | --- |
| No policy in prompt | "Yes, sale items can be returned within 60 days." | Invented |
| Policy in prompt, no out | "Sale items can be returned within 30 days." | May still guess |
| Policy plus "answer only from the policy, else say you do not know" | "Our policy allows returns within 30 days and does not mention sale-item exceptions." | Grounded |

### Mitigations

| Mitigation | How it helps | Limit |
| --- | --- | --- |
| Ground in retrieved sources ([RAG](/learn/ai/rag-retrieval-augmented-generation)) | Model quotes text instead of memory | Retrieval can miss |
| "Answer only from the context; else say you don't know" | Gives an acceptable out | Test it |
| Require quotes, verify them in code | Unsupported claims become detectable | Models can fake quotes, so check programmatically |
| Tools for facts and maths | Truth moves out of the model | Tool results can be wrong |
| Constrain outputs (enums, schemas) | Cannot invent a value outside the set | Can pick the wrong allowed value |
| Lower temperature | Fewer random drifts | Does not fix wrong beliefs |
| Evaluate on a labelled set ([evaluation](/learn/ai/ai-evaluation)) | You cannot fix what you cannot measure | Needs a good dataset |
| Human review for high stakes | Final safety net | Costs time |

You do not eliminate hallucination. You design for it being less likely, detectable, and low-impact.

**In short:** hallucination is a built-in side effect of plausible-text prediction, so ground, constrain, verify, and measure.

## Model families and the landscape

Names and rankings go out of date within months. Learn the dimensions, then look up current names on provider pages and independent leaderboards.

### The dimensions

- **Closed vs open-weight.** Closed models (from OpenAI, Anthropic, Google) are reached by API. Open-weight models (the Llama, Mistral, Qwen, and Gemma families) publish weights you can run yourself. Read the licence, because "open-weight" is not always "open source".
- **Small vs large.** Small models are cheap and fast, and good for classification, routing, and extraction. Large ones handle ambiguity and hard reasoning.
- **Multimodal.** Accepts images, audio, or documents. Useful for reading invoices or screenshots.
- **Reasoning vs fast.** Reasoning models think first and cost more per query.
- **Context and output limits.** Look them up.
- **Tool use and structured output support.** Needed for [agents](/learn/ai/ai-agents).
- **Data terms.** Is your data used for training, how long is it retained, where is it hosted?

### Closed versus open-weight

| Factor | Closed API | Open-weight |
| --- | --- | --- |
| Peak capability | Usually at the frontier | Close behind, competitive for narrow tasks |
| Setup effort | Minutes: get a key | Real work: GPUs and serving ([vLLM and serving](/learn/ai/ai-infrastructure-vllm-and-model-serving)) |
| Cost model | Pay per token | Pay for hardware; cheaper at steady high volume |
| Privacy | Data leaves your boundary | Can stay in your environment |
| Customisation | Prompting, limited fine-tuning | Full fine-tuning and custom serving |
| Vendor risk | Deprecations, price changes | You carry the operations burden |

### How to choose

```mermaid
flowchart TD
    A["Define the task<br/>and success criteria"] --> B["Build a small eval set<br/>20 to 100 real examples"]
    B --> C["Try the cheapest plausible model"]
    C --> D{"Meets quality bar?"}
    D -- "yes" --> E["Check latency, cost,<br/>data terms"]
    D -- "no" --> F["Move up a tier, or add<br/>reasoning, a better prompt, or RAG"]
    F --> C
    E --> G{"Constraints met?"}
    G -- "yes" --> H["Ship, monitor, re-evaluate<br/>when models change"]
    G -- "no" --> I["Consider routing, caching,<br/>or open-weight hosting"]
    I --> C
```

Brightcart routing example:

| Request | Model choice |
| --- | --- |
| "Where is my order?" | Small, fast model plus an order-lookup tool |
| "Classify this email: refund, shipping, other" | Small model with constrained output |
| Messy complaint mixing delay, damage, and billing | Stronger or reasoning model |
| Policy summary for the legal team | Strong model plus human review |

Two habits protect you. Build an eval set early so a model swap is a measured decision. Put a thin interface in front of providers so you can switch ([LLM API engineering](/learn/ai/llm-api-engineering)).

**In short:** choose models by testing a small eval set on your own data, starting with the cheapest option.

## Limits you must design around

### Knowledge cutoff

The model knows nothing after training. Ask about a library released after the cutoff and it may describe an old version or invent an API.

Fix: put current documentation in the context, use search tools, and inject today's date yourself. Example system line: `Today's date is 2026-12-07.`

### Maths and counting

LLMs predict plausible digits. They do not calculate.

```text
Question:  "What is 48,317 x 29,614?"
Model:     a confident-looking number that may be off in a few digits
Code:      python -c "print(48317*29614)"  ->  1430859638
```

Use tools for arithmetic, counting characters, sorting long lists, and exact date maths.

### Statelessness

Each call is independent. Your app builds the message list and re-sends it:

```text
Turn 1 request:  [user1]                     -> 50 input tokens
Turn 2 request:  [user1, asst1, user2]       -> 150 input tokens
Turn 3 request:  [user1, asst1, user2, asst2, user3] -> 300 input tokens
```

You pay for the history again every turn, and it eventually overflows the window. You own memory: decide what to keep, summarise, or drop.

### Other limits

- **Non-determinism.** See sampling.
- **Prompt injection.** Text in the context can carry instructions. The model cannot reliably tell yours from a document's ([AI security](/learn/ai/ai-security)).
- **Sensitivity to phrasing.** Small wording changes can swing results, so prompts need tests.
- **Sycophancy.** Agreeing with the user even when wrong.
- **Uneven quality across languages.**
- **Behaviour change after model updates.**

**In short:** the model does not know recent facts, cannot calculate reliably, and remembers nothing unless you resend it.

## ML essentials: the classic vocabulary

LLMs sit inside the wider field of machine learning. These terms come up in interviews, in design reviews, and when you fine-tune or evaluate.

### Supervised, unsupervised, and self-supervised learning

| Type | Training data | Goal | Brightcart example |
| --- | --- | --- | --- |
| Supervised | Inputs with labels | Predict the label | Email -> "refund" or "shipping" |
| Unsupervised | Inputs only | Find structure | Cluster customers by behaviour |
| Self-supervised | Inputs; labels come from the data | Learn representations | Next-token prediction (LLM pretraining) |
| Reinforcement learning | Reward signals | Maximise reward | RLHF, reasoning training |

Supervised learning splits in two. **Classification** predicts a category. **Regression** predicts a number, such as delivery days.

### Loss and gradient descent

**Analogy.** Hiking down a foggy hill. Loss is your height. You feel which direction slopes down and take a small step. The step size is the **learning rate**.

**Loss** is one number that says how wrong a prediction is. **Gradient descent** repeatedly nudges the model's parameters in the direction that reduces loss. For LLMs the loss is **cross-entropy** on the next token.

Numeric example. The true next token is " days".

```text
Model gives " days" probability 0.90  -> loss = -ln(0.90) = 0.11   (low, good)
Model gives " days" probability 0.10  -> loss = -ln(0.10) = 2.30   (high, bad)
```

**Perplexity** is a related score. Lower is better, and it roughly says how many tokens the model is "torn between".

### Overfitting and underfitting

**Analogy.** A student who memorises last year's exam answers (overfit) versus one who understands the subject (generalises).

- **Underfitting:** poor results even on training data.
- **Overfitting:** great on training data, poor on new data.

Numeric example:

| Epoch | Training accuracy | Validation accuracy | Reading |
| --- | --- | --- | --- |
| 1 | 70% | 69% | Learning |
| 5 | 90% | 88% | Healthy |
| 20 | 99% | 80% | Overfitting: stop earlier |

Remedies: more varied data, a simpler model, regularisation, early stopping.

### Train, validation, and test splits

| Split | Typical share | Purpose |
| --- | --- | --- |
| Training | 60 to 80% | Fit the parameters |
| Validation | 10 to 20% | Tune prompts, thresholds, model choice |
| Test | 10 to 20% | One honest final score |

The rule: never tune on the test set. Each time you adjust after looking at it, it leaks into your decisions. The same applies to prompts. If you edit a prompt until 30 examples pass, you have trained on them.

Also watch for **leakage**: duplicates across splits, or features that would not exist at prediction time.

```mermaid
flowchart LR
    A["Labelled data"] --> B["Training set<br/>fit parameters"]
    A --> C["Validation set<br/>tune and choose"]
    A --> D["Test set<br/>final report, used rarely"]
    B --> E["Model"]
    E --> C
    C -->|"adjust"| E
    E --> D
```

### Classification metrics

Suppose 2 of 100 emails are urgent. A model that always says "not urgent" is 98% accurate and useless. Use better metrics.

```text
Model flags 5 emails urgent. 2 are truly urgent. 2 truly urgent emails exist in total.
Precision = flagged AND truly urgent / flagged         = 2 / 5 = 0.40
Recall    = flagged AND truly urgent / truly urgent    = 2 / 2 = 1.00
F1        = 2 * P * R / (P + R)                        = 0.57
```

- **Precision:** of the flagged items, how many are right (cost of false alarms).
- **Recall:** of the real cases, how many were caught (cost of misses).
- **Confusion matrix:** a table of true versus predicted classes.

Pick by error cost. Missing an urgent complaint is worse than a false alarm, so recall matters more.

### Where classic ML still wins

For tabular data, such as churn from account features, fraud scores, and demand forecasts, gradient-boosted trees and logistic regression are often cheaper, faster, and easier to explain than an LLM. A good pattern is LLM embeddings as input features for a small classical classifier.

**In short:** split data three ways, never tune on the test set, and pick metrics by the cost of each error.

## Hands-on lab: tokenizer and similarity workbench

Time: 2 to 3 hours. You will measure tokens, compare formats and languages, and search Brightcart policy by meaning. No API key is needed.

### Setup

```bash
python -m venv .venv && source .venv/bin/activate
pip install tiktoken sentence-transformers numpy
```

### Part 1: the token report

Save as `lab_tokens.py`:

```python
import json
import tiktoken

enc = tiktoken.get_encoding("o200k_base")
POLICY = "Items may be returned within 30 days of delivery in original condition."

samples = {
    "english": POLICY,
    "json_pretty": json.dumps({"policy": POLICY, "days": 30}, indent=4),
    "json_compact": json.dumps({"policy": POLICY, "days": 30}, separators=(",", ":")),
    "bengali": "পণ্যটি ডেলিভারির ৩০ দিনের মধ্যে ফেরত দেওয়া যাবে।",
    "python": "def can_return(days: int) -> bool:\n    return days <= 30\n",
}
print(f"{'sample':14}{'chars':>7}{'words':>7}{'tokens':>8}{'chars/token':>13}")
for name, text in samples.items():
    n = len(enc.encode(text))
    print(f"{name:14}{len(text):>7}{len(text.split()):>7}{n:>8}{len(text)/n:>13.2f}")
```

Expected shape: `json_pretty` costs more tokens than `json_compact` for the same data, and Bengali has the lowest chars-per-token.

### Part 2: search by meaning

Save as `lab_search.py`:

```python
import numpy as np
from sentence_transformers import SentenceTransformer

POLICY = [
    "Items may be returned within 30 days of delivery in original condition.",
    "Refunds are issued to the original payment method within 5 to 7 business days.",
    "Standard shipping takes 3 to 5 business days; express takes 1 to 2 business days.",
    "Gift cards never expire and cannot be refunded or exchanged.",
    "Damaged items must be reported with a photo within 48 hours of delivery.",
    "Orders can be cancelled free of charge until they are dispatched.",
]
model = SentenceTransformer("all-MiniLM-L6-v2")
doc_vecs = model.encode(POLICY, normalize_embeddings=True)

for q in ["How long do I have to send something back?",
          "My parcel arrived broken",
          "Can I change my mind before it ships?",
          "Do you have an unrelated question about pizza?"]:
    scores = doc_vecs @ model.encode(q, normalize_embeddings=True)
    top = np.argsort(scores)[::-1][:3]
    print(f"\n{q}")
    for i in top:
        print(f"  {scores[i]:.3f}  {POLICY[i]}")
```

### Steps

1. Run Part 1. Record which format wastes the most tokens per character. How much does minifying JSON save?
2. Add three more languages and compare tokens for the same sentence.
3. Run Part 2. Check that each top result is sensible. Note the pizza score. That is your "nothing relevant" baseline.
4. Write `fits_in_window(messages, window, reserve_for_output)` using `tiktoken`.
5. Add five queries of your own, including two that use no words from the policy.

### Acceptance criteria

- Both scripts run in a fresh environment with no API keys.
- The token table covers at least five text types.
- At least four of five queries put the expected policy line first.
- You wrote down a similarity threshold below which the assistant should say "I could not find that in our policy", and justified it with your numbers.
- A 5 to 10 line note explains what surprised you.

### Stretch goals

- Compare a second embedding model and show why raw scores cannot be compared across models.
- Write a toy BPE trainer (about 40 lines) and merge the 50 most frequent pairs of a small text file.
- Call a hosted model five times at `temperature=0` and five times at `temperature=1` and count distinct outputs.
- Plot token growth of a 20-turn chat that re-sends the full history.

## Common mistakes

- **Estimating cost in words.** Fix: count tokens and log `usage` from day one.
- **Treating the model as a database.** Fix: facts come from retrieval or tools.
- **Pasting everything into a giant context.** Fix: retrieve the few relevant passages and measure whether more context helps.
- **Ignoring `max_tokens` and stop reasons.** Fix: check the stop reason; handle `max_tokens` explicitly.
- **Asking for exact arithmetic or counts.** Fix: give the model a calculator or code tool.
- **Tuning temperature and top-p together by feel.** Fix: change one, run an eval, keep what measurably helps.
- **Expecting deterministic output.** Fix: validate outputs and pin model versions.
- **Mixing embedding models in one index.** Fix: store the model name and re-embed fully on change.
- **Picking a model from a leaderboard.** Fix: compare two or three candidates on your own eval set.
- **Using a frontier model for everything.** Fix: route simple tasks to small models.

## Interview and design questions

- **Q: What is an LLM, in one paragraph?**
  A: A neural network, usually a decoder-only transformer, trained to predict the next token. At inference it outputs a probability distribution, a sampler picks a token, and the loop repeats. It has frozen weights, no memory between calls, and produces plausible text rather than verified facts.

- **Q: Why do token counts differ from word counts?**
  A: Tokenizers split text into learned subword pieces. Common English words are one token, while rare words, code, JSON punctuation, and non-English scripts split into more. Cost, latency, and limits are all in tokens, so budgeting in words causes overflow and cost surprises.

- **Q: Why is long context not free?**
  A: Prompt processing grows with length, the KV cache uses GPU memory per request, and time to first token rises. Quality can also drop because relevant facts get diluted or lost in the middle. Retrieving a few passages is usually cheaper and more accurate.

- **Q: What is attention?**
  A: A mechanism where each token compares its query with every earlier token's key, turns the scores into weights with a softmax, and blends the values. It lets the model resolve references and dependencies. It parallelises over positions in training and prefill, but generation is still sequential.

- **Q: Base model versus chat model?**
  A: A base model is the result of pretraining and continues text. A chat model has been instruction-tuned and preference-tuned (RLHF or DPO) to follow instructions and behave safely. Reasoning models add reinforcement learning for long internal thinking.

- **Q: Why do LLMs hallucinate, and how do you limit the damage?**
  A: Training rewards plausible text, facts are stored lossily, and there is no native "I don't know". Ground answers in sources, give an explicit out, verify quotes in code, use tools for facts and maths, constrain outputs, evaluate on labelled data, and add human review for high stakes.

- **Q: When do you lower temperature, and when raise it?**
  A: Low (0 to 0.3) for extraction, classification, code, and policy answers. Higher for brainstorming and drafts. Even temperature 0 is not fully deterministic, so validate anyway.

- **Q: Small or large model for a support assistant?**
  A: Build an eval set from real tickets, try the cheapest plausible model first, and move up only where it fails. Route lookups and classification to small models, and keep large or reasoning models for ambiguous multi-issue complaints. Check latency, cost, and data terms.

- **Q: Why not tune prompts on the test set?**
  A: Each look and adjustment leaks information, so the final number becomes optimistic. Tune on validation data, keep a test set for rare final checks, and watch for leakage between splits.

- **Q: What is cosine similarity, and what are its caveats?**
  A: The cosine of the angle between two vectors, measuring direction and ignoring length. Scores only compare within one embedding model, thresholds need calibration on your data, and high similarity means topical closeness, not factual correctness.

## Checklist

- [ ] I can explain the next-token loop and why generation is sequential.
- [ ] I can count tokens with `tiktoken` and explain why the result differs from a word count.
- [ ] I know input and output limits, and I always set `max_tokens` and check the stop reason.
- [ ] I can describe the KV cache and why long prompts cost time and memory.
- [ ] I computed cosine similarity by hand and with code.
- [ ] I can sketch attention (Q, K, V) and explain decoder-only and the causal mask.
- [ ] I can describe pretraining, instruction tuning, RLHF or DPO, and reasoning training.
- [ ] I can choose temperature, top-p, and stop sequences deliberately.
- [ ] I can list five causes of hallucination and four mitigations.
- [ ] I can explain train/validation/test, overfitting, loss, precision, and recall.
- [ ] I completed the lab and wrote down a similarity threshold with evidence.

## Next step

Now that you know how the model behaves, learn to steer it. Continue with [prompt and context engineering](/learn/ai/prompt-and-context-engineering), where you write system prompts, get reliable structured output, and manage everything that goes into the context window.
