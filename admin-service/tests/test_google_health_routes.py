import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/deployment"))
from compile_config import site


class HealthCallbackRoute(unittest.TestCase):
    def test_external_redirect_has_a_dedicated_get_route_to_the_test_worker(self):
        profile = {"id": "test", "environment": "test", "domains": ["test.example"],
                   "public": {"accessGateway": True, "apps": [], "catalog": {}}}
        config = site(profile)
        self.assertIn("method GET\n    path /google-health/callback", config)
        self.assertIn("reverse_proxy @googleHealthCallback solid-dataspace-live-test-solid-data-connection-sync-worker:8080", config)
        self.assertIn("handle @workerParticipants", config)
