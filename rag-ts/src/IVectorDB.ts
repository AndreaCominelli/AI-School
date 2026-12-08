import type { Embedding, EmbeddingModel, RerankResult } from "ai";
import type { Chunk } from "./utils";

export interface IVectorDB {
    initDB: () => void;
    search: (query: string, k: number) => Promise<RerankResult<Chunk>>;
    getInputData: () => Chunk[],
    getEmbeddingModel: () => EmbeddingModel,
    getEmbeddings: () => Embedding[]
}