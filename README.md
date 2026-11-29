# Jellyfin Cast Controller


# Proxy architecture

      INTERNET
            |
            |
      +-----+-----+
      |           |
   PORT 80     PORT 443
      |           |
      v           v
HTTPS Redirect  TLS Handler
      |           |
      |           v
      |     Load SSL Certs
      |           |
      |           v
      |     Request Context
      |           |
      |           v
      |    Interceptor Engine
      |           |
      |     +-----+-----+
      |     |           |
      |   Match       No Match
      |     |           |
      |     v           |
      |  Intercept      |
      |     |           |
      |     v           v
      |  Modify /   Route Resolver
      |  Block          |
      |                 v
      |           Target Host:Port
      |                 |
      |                 v
      |           Reverse Proxy
      |                 |
      |                 v
      |           Backend Server
      |
      v
   HTTPS


Also, the example uses HTTP between the proxy and backend. If the upstream server supports HTTPS, the proxy should support HTTPS targets too.

One particularly important detail: the current interceptor implementation modifies request headers and paths, but does not rewrite request bodies. Body rewriting requires buffering or streaming transformations and needs separate handling.