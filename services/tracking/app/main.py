import hmac
import json
import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field

from . import assist, optimizer, tracking
from .config import settings

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("tracking")
# httpx logs full URLs at INFO level; keep them out of our logs.
logging.getLogger("httpx").setLevel(logging.WARNING)


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = AsyncConnectionPool(
        settings.database_url,
        min_size=1,
        max_size=5,
        open=False,
        timeout=5,
        check=AsyncConnectionPool.check_connection,
        kwargs={"row_factory": dict_row, "options": f"-c search_path={settings.db_schema}"},
    )
    await app.state.pool.open()
    async with httpx.AsyncClient() as client:
        app.state.http = client
        yield
    await app.state.pool.close()


app = FastAPI(title="RouteSphere tracking service", version="1.0.0", lifespan=lifespan)


def require_key(x_service_key: str = Header(default="")):
    if not hmac.compare_digest(x_service_key.encode(), settings.service_key.encode()):
        raise HTTPException(401, "Service key is missing or wrong")


async def db(request: Request):
    async with request.app.state.pool.connection() as conn:
        yield conn


private = [Depends(require_key)]


@app.middleware("http")
async def access_log(request: Request, call_next):
    started = time.perf_counter()
    response = await call_next(request)
    log.info(
        json.dumps(
            {
                "service": "tracking",
                "requestId": request.headers.get("x-request-id"),
                "path": request.url.path,
                "status": response.status_code,
                "ms": round((time.perf_counter() - started) * 1000),
            }
        )
    )
    return response


@app.exception_handler(ValueError)
async def bad_value(_: Request, err: ValueError):
    return JSONResponse({"detail": str(err)}, status_code=422)


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
async def ready(conn=Depends(db)):
    await conn.execute("SELECT 1")
    return {"status": "ready"}


@app.post("/route/optimize", dependencies=private)
def optimize(body: optimizer.RouteRequest) -> optimizer.RoutePlan:
    return optimizer.optimize(body)


@app.post("/gps", dependencies=private)
async def gps(body: tracking.GpsEvent, conn=Depends(db)) -> tracking.GpsResult:
    return await tracking.ingest(conn, body)


@app.post("/eta", dependencies=private)
def eta(body: tracking.EtaRequest) -> list[datetime]:
    return tracking.etas(body)


@app.get("/fleet/report", dependencies=private)
async def report(conn=Depends(db)) -> list[dict]:
    return await tracking.fleet_report(conn)


class EmbedRequest(BaseModel):
    texts: list[str] = Field(max_length=100)


@app.post("/assist/embed", dependencies=private)
def embed(body: EmbedRequest) -> dict:
    return {"version": assist.EMBED_VERSION, "vectors": [assist.embed(t) for t in body.texts]}


@app.post("/assist/answer", dependencies=private)
async def answer(body: assist.AnswerRequest, request: Request) -> assist.Answer:
    return await assist.answer(body, request.app.state.http)
