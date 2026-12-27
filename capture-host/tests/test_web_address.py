# tepna-capture — tests/test_web_address.py
# Copyright 2026 Michal Planicka · SPDX-License-Identifier: Apache-2.0
"""The address of the monitor page: a config that names none keeps every interface and says so."""

import logging

import pytest

import capture


@pytest.mark.parametrize("wcfg", [{}, {"host": None}, {"host": ""}], ids=["no line", "null", "empty"])
def test_a_config_with_no_host_keeps_every_interface_and_the_journal_says_it(wcfg, caplog):
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        assert capture.web_address(wcfg) == ("0.0.0.0", 8760)
    said = [r for r in caplog.records if "web.host" in r.getMessage()]
    assert [r.levelno for r in said] == [logging.WARNING]
    assert "every interface (0.0.0.0:8760)" in said[0].getMessage()


@pytest.mark.parametrize("host", ["127.0.0.1", "0.0.0.0"])
def test_a_config_that_names_its_host_is_obeyed_in_silence(host, caplog):
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        assert capture.web_address({"host": host, "port": "9001"}) == (host, 9001)
    assert caplog.records == []


def test_the_warning_names_the_port_of_the_config(caplog):
    with caplog.at_level(logging.INFO, logger=capture.log.name):
        assert capture.web_address({"port": 9001}) == ("0.0.0.0", 9001)
    assert "(0.0.0.0:9001)" in caplog.text
