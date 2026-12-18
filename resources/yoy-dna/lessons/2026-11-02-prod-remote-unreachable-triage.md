# [remote-access] "Cannot reach it" has three distinct causes — diagnose by layer

## Task
A remote machine (SSH, or a host behind a VPN) suddenly cannot be reached, and you need to know whether the host is offline, the network is at fault, or authentication failed, before deciding what to do.

## Solution
- **"Cannot reach it" is not "disconnected"**. Offline host, network layer and authentication layer are three different problems with three different fixes. Diagnose by layer before acting.
- **Step 1 — is the host online?** Check the mesh/VPN member list, or ping the host. A host shown offline is asleep, powered down or off the network: ask the user to wake it, or wait. Retrying harder does nothing.
- **Step 2 — the network layer**: probe the port (`nc -vz <host> 22`; `Test-NetConnection <host> -Port 22` on Windows). A port that answers but refuses the connection means the host is up and the network is fine.
- **Step 3 — authentication**: `Permission denied (publickey)` means the host is up but the key is wrong or has been replaced. Use the right key or ask the user; do not treat it as a disconnect and reconnect in a loop.
- **Connecting but no response is not necessarily a hung program**: check power/sleep policy and clock skew on the host before blaming the remote process.
- **At most two retries per layer, and say which layer the diagnosis reached.** Never loop blindly.
