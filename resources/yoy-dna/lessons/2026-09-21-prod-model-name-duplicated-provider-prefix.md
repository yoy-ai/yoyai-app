# [api-network] A duplicated provider prefix in a model name stops replies outright

## Task
An assistant stopped replying entirely. Every incoming message failed at once. The log showed `Stream error: Unknown Model, please check the model code.`

## Solution
The `apiKeys[].model` field is stored without the provider prefix. One entry held `zai-coding/glm-5.3-flash`, with the prefix repeated, instead of `glm-5.3-flash`. The provider rejected the model name and the request died.

The rule: the `model` field carries the bare model identifier only; the provider is a separate field. When every message fails instantly with an unknown-model error, read the stored `model` values and look for a slash. The failover chain did not rescue this, because a bad model name is not treated as an exhausted key, so the request was never retried on the next key in the chain.

## Why it bites
The entry looks plausible at a glance, since the prefixed form is how the same model is written elsewhere in conversation and documentation.
