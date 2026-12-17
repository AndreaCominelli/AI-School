import os
from anthropic import Anthropic
from anthropic.types import Message
from voyageai.object.reranking import RerankingResult

class Claude:
    client = None
    def __init__(self):
        self.client = Anthropic(
            api_key=os.environ.get("ANTHROPIC_API_KEY")
        )

    def query(self, query: str, docs: list[RerankingResult]) -> str:
        if query is not None and docs is not None:
            topDocuments = '\n'.join([
                doc.document
                for doc in docs
            ])

            prompt = f"""\
                You have been tasked with helping us to answer the following query:
                <query>
                {query}
                </query>
                You have access to the following documents which are meant to provide context as you answer the query:
                <documents>
                {topDocuments}
                </documents>
                Please remain faithful to the underlying context, never deviate from it. If you do not know the answer, please just tell us.
                Answer the question now, and avoid providing preamble such as 'Here is the answer', etc. \
                You must not mentioned the document in the output. Just use it to build a good response. \
            """

            response: Message = self.client.messages.create(
                max_tokens=1024,
                model=os.getenv("ANTHROPIC_MODEL") or 'claude-haiku-4-5',
                messages=[{ "role": 'user', "content": prompt }],
                cache_control={ "type": 'ephemeral', "ttl": '1h' }
            )

            resp: str = ""
            for block in response.content:
                if block.type == 'text':
                    resp = resp.join(block.text)

            return resp

        else:
            raise RuntimeError("Query or documents are not specified")
