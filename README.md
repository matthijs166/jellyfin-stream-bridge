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
