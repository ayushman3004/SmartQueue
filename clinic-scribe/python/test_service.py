import secrets
import unittest
from unittest.mock import Mock

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from service import MAX_FRAME, create_app


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.speech = Mock()
        self.ai = Mock(return_value=["medications", "diagnosis"])
        token = secrets.token_hex(32)
        app = create_app(token, {"en-IN": self.speech}, self.ai)
        self.client = TestClient(app, headers={"Authorization": "Bearer " + token})

    def test_requires_api_secret_and_rejects_browsers(self):
        ready = self.client.get("/ready")
        self.assertEqual(ready.headers["cache-control"], "no-store")
        self.assertEqual(ready.json(), {"languages": ["en-IN"]})
        for headers in ({"Origin": "https://serveq.tech"}, {"Authorization": ""}, {"Authorization": "Bearer wrong"}):
            self.assertEqual(self.client.get("/ready", headers=headers).status_code, 403)
            self.assertEqual(self.client.post("/classify", headers=headers, json=[]).status_code, 403)
            self.assertEqual(self.client.post("/roles", headers=headers, json=["text"]).status_code, 403)
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect("/live/en-IN", headers=headers):
                    self.fail("Unauthorized stream accepted")
        self.speech.recognizer.assert_not_called()
        self.ai.assert_not_called()
        with self.assertRaises(ValueError):
            create_app("", {"en-IN": self.speech}, self.ai)

    def test_live_audio_replaces_partial_text_and_drains_on_finish(self):
        recognizer = self.speech.recognizer.return_value
        recognizer.AcceptWaveform.side_effect = [False, True]
        recognizer.PartialResult.return_value = '{"partial":"provisional"}'
        recognizer.Result.return_value = '{"text":"first segment"}'
        recognizer.FinalResult.return_value = '{"text":"last segment"}'
        with self.client.websocket_connect("/live/en-IN") as socket:
            self.assertEqual(socket.receive_json(), {"ready": True})
            socket.send_bytes(bytes(6400))
            self.assertEqual(socket.receive_json(), {"partial": "provisional"})
            socket.send_bytes(bytes(6400))
            self.assertEqual(socket.receive_json(), {"text": "first segment", "start": 0})
            socket.send_text("finish")
            self.assertEqual(socket.receive_json(), {"text": "last segment", "start": 0.4, "done": True})
        self.ai.assert_not_called()

    def test_invalid_audio(self):
        for pcm in (bytes(MAX_FRAME + 2), b"\0", b""):
            with self.client.websocket_connect("/live/en-IN") as socket:
                self.assertTrue(socket.receive_json()["ready"])
                socket.send_bytes(pcm)
                with self.assertRaises(WebSocketDisconnect):
                    socket.receive_json()
        self.speech.recognizer.return_value.AcceptWaveform.assert_not_called()

    def test_label_contract(self):
        items = [{"role": "patient", "text": "Private text"}, {"role": "doctor", "text": "Synthetic"}]

        def send(data):
            return self.client.post("/classify", json=data)

        self.assertEqual(send(items).json()["selections"], ["omit", "diagnosis"])
        for invalid in ([], [dict(items[0], patientId="123")], [dict(items[0], role="omit")], ["text"], items * 130):
            self.assertEqual(send(invalid).status_code, 400)
        self.ai.assert_called_once_with(items)
        for result in (["diagnosis"], ["symptoms", "new recommendation"], "invalid"):
            self.ai.return_value = result
            self.assertEqual(send(items).status_code, 502)
        self.ai.side_effect = ValueError("Private text")
        response = send(items)
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("Private text", response.text)

    def test_roles_only_accept_plain_segments_and_return_aligned_labels(self):
        segments = ["What brings you in?", "My head hurts.", "unclear"]
        roles = ["doctor", "patient", "unknown"]
        self.ai.return_value = roles
        response = self.client.post("/roles", json=segments)
        self.assertEqual(response.json(), {"roles": roles})
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.ai.assert_called_once_with(segments, speakers=True)
        for invalid in [[], [" "], [{"role": "doctor", "text": "private"}], [None], ["x"] * 251, ["z" * 10001]]:
            self.assertEqual(self.client.post("/roles", json=invalid).status_code, 400)
        self.assertEqual(self.client.post("/roles", json=["a" * 9000] * 8).status_code, 413)
        for bad in [["doctor"], ["patient", "doctor", "diagnosis"], "doctor"]:
            self.ai.return_value = bad
            self.assertEqual(self.client.post("/roles", json=segments).status_code, 502)
        self.ai.side_effect = ValueError("private transcript")
        failure = self.client.post("/roles", json=segments)
        self.assertEqual(failure.status_code, 503)
        self.assertNotIn("private transcript", failure.text)


if __name__ == "__main__":
    unittest.main()
