# Тести ядра прошивки звичайним gcc (без заліза й без PlatformIO): make -C firmware/test
# make -C firmware/test dump — ще й пакети 60 с «поїздки» для tests/fw-roundtrip.mjs (firmware/test/build/packets.txt)
CC ?= gcc
CFLAGS ?= -std=c99 -O1 -Wall -Wextra -Werror -pedantic -D_DEFAULT_SOURCE
CORE := ../core
OUT := build

.PHONY: test dump clean
test: $(OUT)/test_core
	./$(OUT)/test_core

dump: $(OUT)/test_core
	./$(OUT)/test_core --dump $(OUT)/packets.txt

$(OUT)/test_core: test_core.c $(CORE)/reis_core.c $(CORE)/reis_sim.c $(CORE)/reis_core.h $(CORE)/reis_sim.h
	@mkdir -p $(OUT)
	$(CC) $(CFLAGS) -I$(CORE) -o $@ test_core.c $(CORE)/reis_core.c $(CORE)/reis_sim.c -lm

clean:
	rm -rf $(OUT)
