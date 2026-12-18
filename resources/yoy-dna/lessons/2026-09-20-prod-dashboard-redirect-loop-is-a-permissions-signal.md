# [browser-automation] A dashboard that keeps redirecting to home is a permissions signal

## Task
Check whether a developer account registration had completed. Every settings or account page redirected back to the home screen.

## Solution
The redirect loop was not a rendering fault. The signed-in identity had no developer-program entitlement, so each restricted route bounced to home. The "My access" page confirmed it: an empty workspace list under `Programs`. Direct navigation to the enrolment page returned an explicit `Access restricted` message, which was the only page that stated the real problem. The pages also rendered as a shell with `bodyLen=15`, navigation only and no content.

The rule: when a console keeps bouncing a route back to its landing page, stop retrying and read the access or permissions page, or hit the enrolment URL directly. Check the server's stored state rather than the client-side SPA store. A redirect is the server's way of saying the identity lacks an entitlement; no amount of waiting or page reloads will change it.

A later pass on the same account, after verification completed, showed the full navigation including "Apps and games" and a "New product" button. Comparing the navigation items present is a quick way to tell provisional from fully enabled.
