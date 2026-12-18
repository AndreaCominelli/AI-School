from fastapi import HTTPException, Request
from src.VectorDB import VectorDB
from src.Claude import Claude

async def initVectorDB(request: Request) -> VectorDB:
    state = request.app.state

    if getattr(state, "db", None) is not None:
        return state.db

    async with state.init_lock:
        # ricontrollo: un'altra richiesta potrebbe aver finito mentre aspettavo il lock
        if getattr(state, "db", None) is None:
            try:
                state.db = await VectorDB.instance("../data/json/")
            except Exception as e:
                raise HTTPException(status_code=503, detail=e.__str__())

    return state.db

async def initClaude(request: Request) -> Claude:
    state = request.app.state

    if getattr(state, "claude", None) is not None:
        return state.claude

    async with state.init_lock:
        # ricontrollo: un'altra richiesta potrebbe aver finito mentre aspettavo il lock
        if getattr(state, "claude", None) is None:
            try:
                state.claude = Claude()
            except Exception as e:
                raise HTTPException(status_code=503, detail=e.__str__())

    return state.claude