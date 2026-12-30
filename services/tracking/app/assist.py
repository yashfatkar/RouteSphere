"""Turns facts chosen by the API into a short answer with numbered sources.

The API decides what a user may see. This module only ever receives facts that
user is allowed to read, so it cannot leak anything else.
"""

import asyncio
import hashlib
import json
import logging
import math
import re
from pathlib import Path

import httpx
from pydantic import BaseModel, Field, ValidationError

from .config import settings

log = logging.getLogger("assist")
EMBED_VERSION = "hash-v1"
DIM = 256
PROMPT_VERSION = "answer-v1"
PROMPT = (Path(__file__).parent / "prompts" / f"{PROMPT_VERSION}.txt").read_text()
STOP = set("a an the is are was were be of to in on at for and or my me i it do does how what when where which who can "
           "will this that with from by about please show tell give".split())  # fmt: skip
_slots = asyncio.Semaphore(4)


class Fact(BaseModel):
    source: str = Field(max_length=120)
    text: str = Field(max_length=2000)


class AnswerRequest(BaseModel):
    question: str = Field(min_length=1, max_length=500)
    facts: list[Fact] = Field(max_length=12)


class Answer(BaseModel):
    answer: str
    citations: list[int]
    evidence: str  # "strong", "some" or "none"
    provider: str
    prompt_version: str = PROMPT_VERSION
    tokens: int = 0


class ModelReply(BaseModel):
    answer: str = Field(min_length=1, max_length=1500)
    citations: list[int] = Field(min_length=1)


def words(text: str) -> list[str]:
    found = re.findall(r"[a-z]+-\d+|[a-z0-9]+", text.lower())
    return [w[:-1] if len(w) > 3 and w.endswith("s") else w for w in found if w not in STOP]


def embed(text: str) -> list[float]:
    """Word-hash vector: free, offline and repeatable. It matches words, not deep meaning."""
    vec = [0.0] * DIM
    for w in words(text):
        h = int.from_bytes(hashlib.md5(w.encode()).digest()[:4], "big")
        vec[h % DIM] += 1.0
    size = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / size for v in vec]


def builtin_answer(req: AnswerRequest) -> Answer:
    if not req.facts:
        return Answer(
            answer="I could not find anything about that in the records you can see.",
            citations=[], evidence="none", provider="builtin",
        )  # fmt: skip
    shown = req.facts[:4]
    lines = [f"{f.text} [{i}]" for i, f in enumerate(shown, 1)]
    more = len(req.facts) - len(shown)
    if more > 0:
        lines.append(f"There are {more} more matching records. Open the Shipments page to see all of them.")
    return Answer(
        answer="\n".join(lines),
        citations=list(range(1, len(shown) + 1)),
        evidence="strong" if len(shown) > 1 or re.search(r"[A-Z]{3}-\d+", req.question.upper()) else "some",
        provider="builtin",
    )


async def model_answer(req: AnswerRequest, client: httpx.AsyncClient) -> Answer:
    facts = "\n".join(f"[{i}] ({f.source}) {f.text}" for i, f in enumerate(req.facts, 1))
    body = {
        "model": settings.assist_model,
        "temperature": 0,
        "max_tokens": 400,
        "messages": [
            {"role": "system", "content": PROMPT},
            {"role": "user", "content": f"FACTS:\n{facts}\n\nQUESTION:\n{req.question}"},
        ],
    }
    for attempt in range(3):
        try:
            res = await client.post(
                f"{settings.assist_base_url}/chat/completions",
                json=body,
                headers={"Authorization": f"Bearer {settings.assist_key}"},
                timeout=settings.assist_timeout_s,
            )
            if res.status_code == 429 or res.status_code >= 500:
                raise httpx.HTTPError(f"status {res.status_code}")
            break
        except httpx.HTTPError:
            if attempt == 2:
                raise
            await asyncio.sleep(0.3 * 2**attempt)
    res.raise_for_status()
    data = res.json()
    reply = ModelReply.model_validate(json.loads(data["choices"][0]["message"]["content"]))
    if any(c < 1 or c > len(req.facts) for c in reply.citations):
        raise ValueError("answer cites a fact that was not given")
    return Answer(
        answer=reply.answer, citations=sorted(set(reply.citations)), evidence="some",
        provider=settings.assist_model, tokens=data.get("usage", {}).get("total_tokens", 0),
    )  # fmt: skip


async def answer(req: AnswerRequest, client: httpx.AsyncClient) -> Answer:
    if not req.facts or not settings.assist_base_url:
        return builtin_answer(req)
    try:
        async with _slots:
            return await model_answer(req, client)
    except (httpx.HTTPError, ValidationError, ValueError, KeyError, IndexError, TypeError) as err:
        log.warning("model failed, using the built-in answer: %s", type(err).__name__)
        fallback = builtin_answer(req)
        fallback.provider = "builtin-fallback"
        return fallback
