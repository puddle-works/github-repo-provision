# The gh CLI is how the app reaches GitHub (Deno.Command), which swamp flags.
ACCEPTED_WARNINGS = deno-command

include puddle.mk

.PHONY: test
test: ## Run every extension test
	$(DENO) test --allow-read extensions/models/
