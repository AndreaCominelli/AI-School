from fastapi import FastAPI, Request
from contextlib import asynccontextmanager
from src.VectorDB import VectorDB
from src.Claude import Claude

@asynccontextmanager
async def lifespan(app: FastAPI):
    # startup
    app.state.db = await VectorDB.instance('./data/json/')
    app.state.claude = Claude()
    yield
    # shutdown: qui chiudi eventuali connessioni

app = FastAPI(lifespan=lifespan)

@app.get("/")
async def root():
    return {"message": "Hello World"}

@app.get("/query")
async def query(request: Request):
    db: VectorDB = request.app.state.db
    claude: Claude = request.app.state.claude

    body = await request.json()
    q = body["query"]

    docs = await db.search(q)
    resp = claude.query(q, docs=docs.results)

    return {"message": f"{resp}"}