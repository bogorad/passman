// vptr: a persistent virtual pointer for a headless wlroots compositor.
// The headless Sway session has no input devices, so the seat has no pointer
// and swaymsg "seat cursor" clicks reach no client. vptr creates one
// zwlr_virtual_pointer_v1 and keeps it while it runs. Commands on stdin, one
// per line:
//   abs X Y        move to X,Y (output pixels, extent W x H given in argv)
//   press CODE     button press (272 left, 273 right, 274 middle)
//   release CODE   button release
//   quit
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wayland-client.h>
#include "wlr-virtual-pointer-unstable-v1-client-protocol.h"

static struct wl_seat *seat;
static struct zwlr_virtual_pointer_manager_v1 *manager;

static void global(void *data, struct wl_registry *r, uint32_t name, const char *iface, uint32_t version) {
	(void)data; (void)version;
	if (strcmp(iface, wl_seat_interface.name) == 0 && seat == NULL)
		seat = wl_registry_bind(r, name, &wl_seat_interface, 1);
	else if (strcmp(iface, zwlr_virtual_pointer_manager_v1_interface.name) == 0)
		manager = wl_registry_bind(r, name, &zwlr_virtual_pointer_manager_v1_interface, 1);
}
static void global_remove(void *data, struct wl_registry *r, uint32_t name) { (void)data; (void)r; (void)name; }
static const struct wl_registry_listener listener = { global, global_remove };

static uint32_t now_ms(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint32_t)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}

int main(int argc, char **argv) {
	uint32_t w = argc > 1 ? (uint32_t)atoi(argv[1]) : 1920, h = argc > 2 ? (uint32_t)atoi(argv[2]) : 1080;
	struct wl_display *d = wl_display_connect(NULL);
	if (!d) { fprintf(stderr, "vptr: cannot connect to Wayland\n"); return 1; }
	struct wl_registry *reg = wl_display_get_registry(d);
	wl_registry_add_listener(reg, &listener, NULL);
	wl_display_roundtrip(d);
	if (!seat || !manager) { fprintf(stderr, "vptr: no seat or virtual pointer manager\n"); return 1; }
	struct zwlr_virtual_pointer_v1 *p = zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, seat);
	wl_display_roundtrip(d);
	fprintf(stderr, "vptr: ready %ux%u\n", w, h);
	char line[128];
	while (fgets(line, sizeof line, stdin)) {
		unsigned x, y, code;
		if (sscanf(line, "abs %u %u", &x, &y) == 2) {
			zwlr_virtual_pointer_v1_motion_absolute(p, now_ms(), x, y, w, h);
		} else if (sscanf(line, "press %u", &code) == 1) {
			zwlr_virtual_pointer_v1_button(p, now_ms(), code, WL_POINTER_BUTTON_STATE_PRESSED);
		} else if (sscanf(line, "release %u", &code) == 1) {
			zwlr_virtual_pointer_v1_button(p, now_ms(), code, WL_POINTER_BUTTON_STATE_RELEASED);
		} else if (strncmp(line, "quit", 4) == 0) {
			break;
		} else {
			continue;
		}
		zwlr_virtual_pointer_v1_frame(p);
		if (wl_display_roundtrip(d) < 0) { fprintf(stderr, "vptr: display error\n"); return 1; }
	}
	zwlr_virtual_pointer_v1_destroy(p);
	wl_display_roundtrip(d);
	wl_display_disconnect(d);
	return 0;
}
