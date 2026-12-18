# [remote-ops] Home-network IPs move — use a stable host identity, not a DHCP address

## Task
Administer machines in a home or small-office fleet (a Mac mini, a NAS, a workstation) over SSH, and connections start failing or behaving oddly.

## Solution
- **DHCP addresses drift**: a reboot, sleep or router reassignment changes the IP. Never write an IP into scripts and config as a long-term identity.
- **Prefer a stable identity**: an mDNS hostname (`machine.local`) or a direct link (Thunderbolt bridge) is far more stable than a DHCP lease.
- **SSH timing out while the machine should be up → suspect IP drift first**: ping the hostname, scan the subnet for the new address, update the config. Do not conclude the machine is dead.
- **A host key mismatch is the classic symptom of address reuse**: an old IP reassigned to a second device makes the stale `known_hosts` entry block the connection — remove that single entry and reconnect.
- **Reachable but with abnormal latency** (seconds per packet) means the machine is asleep or badly loaded, not that the network is broken: check power/sleep settings and CPU before reinstalling anything.
