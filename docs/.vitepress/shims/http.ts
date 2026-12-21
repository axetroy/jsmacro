export function createServer() {
  return { listen() {}, close() {} };
}
export function request() {
  return {};
}
export class IncomingMessage {}
export class ServerResponse {}
export default { createServer, request, IncomingMessage, ServerResponse };