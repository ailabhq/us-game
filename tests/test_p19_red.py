import unittest


class Red(unittest.TestCase):
    def test_fails(self):
        self.assertEqual(1, 2)
