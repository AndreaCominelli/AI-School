import asyncio
from fastapi import FastAPI, Request, Depends
from contextlib import asynccontextmanager
from schemas.output import ModelOutput
from schemas.input import ModelQuery
from src.initClients import initClaude, initVectorDB
from src.VectorDB import VectorDB
from src.Claude import Claude

@asynccontextmanager
async def lifespan(app: FastAPI):
    # startup
    app.state.db = None
    app.state.claude = None
    app.state.init_lock = asyncio.Lock()
    yield
    # shutdown: qui chiudi eventuali connessioni

app = FastAPI(lifespan=lifespan)

@app.get("/")
async def root():
    return {"message": "Hello World"}

@app.post("/query")
async def query(
    body: ModelQuery,
    db: VectorDB = Depends(initVectorDB),
    claude: Claude = Depends(initClaude)
) -> ModelOutput:
    q = body.query

    docs = await db.search(q)
    resp = claude.query(q, docs=docs.results)
    output = ModelOutput(resp)

    return output