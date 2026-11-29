import { IncomingMessage, ServerResponse } from "http";

function redirect(
    req: IncomingMessage,
    res: ServerResponse,
    destination: string,
    statusCode: number = 301
): void {

    res.writeHead(statusCode, {
        Location: destination,
        "Cache-Control": "no-store"
    });

    res.end();
}

export default redirect;