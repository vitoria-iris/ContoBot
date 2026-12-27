# doug-0240: A server that asks for its sign-in inside MCP waits to be reconnected

Status: accepted (2026-12-27). This instance's own; amends ADR 0016 and doug-0132.

## Context

Servers built to the OpenAI Apps SDK (CapCut is one) answer every request with HTTP 200. They declare `oauth2` in each
tool's `securitySchemes` and ask for the sign-in inside a tool's result, in `_meta["mcp/www_authenticate"]`, never with
a 401. ContoBot read a 200 as "no sign-in needed": the server was connected without one, stayed "connected", and agents
saw only tool errors.

## Decision

- A listed tool keeps its `securitySchemes` (on the tool, or mirrored in its `_meta`). In memory with the listing;
  nothing new is stored.
- A server that answers the probe without credentials and whose tools **all** declare only `oauth2` is not connected:
  the person is sent to sign in, as for a 401 (OAuth discovered from its protected-resource metadata; a key asked for
  when there is none). A tool that declares nothing, or `noauth` too, leaves the server open.
- A connection that already has no credential, to such a server, is marked to reconnect when its tools are listed.
- A result carrying a challenge is a refused call, the same as a 401: an OAuth token is renewed once and the call sent
  again; still refused, or with nothing to renew, the connection is marked to reconnect. The server refused the call
  without running it, so sending it again is safe.
- "Reconectar" signs in when **any** of the server's tools declares `oauth2`, so a server with open and signed-in tools
  that refused a call can be signed in to.

## Consequences

- A server with open and signed-in tools, connected without a sign-in, loses its open tools once one of the others is
  called, until someone signs in.
- A challenge for a wider scope (`insufficient_scope`) reads the same way: the connection waits for a new sign-in.
