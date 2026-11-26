package main

import "testing"

func TestActivationListenersRejectsBadEnvironment(t *testing.T) {
	cases := []struct{ pid, fds, names string }{
		{"1", "2", "native:dux"},    // wrong pid
		{"42", "", "native:dux"},    // no fds
		{"42", "1", "native"},       // one fd
		{"42", "3", "native:dux:x"}, // three fds
		{"42", "2", "native"},       // name count mismatch
		{"42", "x", "native:dux"},   // not a number
	}
	for _, c := range cases {
		if _, _, err := activationListeners(42, c.pid, c.fds, c.names); err == nil {
			t.Fatalf("accepted %+v", c)
		}
	}
}
