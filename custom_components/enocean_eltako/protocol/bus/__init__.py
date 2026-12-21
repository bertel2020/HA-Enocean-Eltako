"""Eltako RS485 bus of the series 14: what can be read from it without writing to it.

observe.py only listens and rests on what Eltako publishes. fam.py asks the FAM14 for its base ID
and the device list over its USB port; Eltako does not publish that protocol (see fam.py).
Nothing here writes to the memory of a bus device.
"""
