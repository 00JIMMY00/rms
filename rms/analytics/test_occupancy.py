import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import Mock, patch

import frappe

from rms.analytics.operations import occupancy, overlap_minutes, working_windows


class TestOccupancy(unittest.TestCase):
	def test_overlap_handles_unordered_windows_gaps_and_shared_endpoints(self):
		start = datetime(2026, 11, 9)

		def windows(pairs):
			return [(start + timedelta(minutes=a), start + timedelta(minutes=b)) for a, b in pairs]

		# The first busy period spans three openings. Two other visits overlap,
		# another only touches closing, and reversed/empty intervals contribute nothing.
		busy = windows([(100, 120), (50, 10), (0, 65), (78, 92), (89, 100), (66, 66)])
		work = windows([(75, 90), (45, 60), (88, 100), (10, 20), (25, 40)])
		self.assertEqual(overlap_minutes(busy, work), 62)
		self.assertEqual(overlap_minutes(work, busy), 62)
		self.assertEqual(overlap_minutes([], work), 0)
		self.assertEqual(overlap_minutes(busy, []), 0)

	def test_visible_tables_share_only_their_own_store_hours(self):
		start = datetime(2026, 11, 9)
		end = start + timedelta(days=1)
		tables = [
			frappe._dict(store=store, dining_table=table, dining_area=area)
			for store, table, area in (
				("A", "A1", "Hall"),
				("A", "A2", "Hall"),
				("B", "B1", "Hall"),
				("C", "C1", "Patio"),
			)
		]
		orders = [
			frappe._dict(
				dining_table=table,
				status="Paid",
				order_name=name,
				creation=start + timedelta(hours=opened),
				last_payment_at=start + timedelta(hours=paid),
			)
			for table, name, opened, paid in (
				("A1", "O1", 7, 10),
				("A1", "O2", 9.5, 11),
				("B1", "O3", 8, 11),
			)
		]
		schedules = [
			frappe._dict(parent=store, weekday="Monday", enabled=1, from_time=opens, to_time=closes)
			for store, opens, closes in (("A", "08:00:00", "12:00:00"), ("B", "09:00:00", "10:00:00"))
		]
		ctx = SimpleNamespace(
			start=start,
			end=end,
			filters=frappe._dict(working_hours_only=1, dining_area="Hall"),
			query=Mock(side_effect=[orders, tables, schedules]),
			accepts=lambda row: True,
		)
		with (
			patch("rms.analytics.operations.now_datetime", return_value=end),
			patch("rms.analytics.operations.working_windows", wraps=working_windows) as build_hours,
		):
			_, rows = occupancy(ctx)
		self.assertEqual(build_hours.call_count, 2)
		self.assertEqual(
			[(r["dining_table"], r["working_minutes"], r["busy_minutes"], r["turnovers"]) for r in rows],
			[("A1", 240, 180, 2), ("A2", 240, 0, 0), ("B1", 60, 60, 1)],
		)

	def test_full_day_has_no_available_time_before_the_period_starts(self):
		start = datetime(2026, 11, 9)
		table = frappe._dict(dining_table="A1", dining_area="Hall", store="A")
		for now in (start - timedelta(days=1), start):
			ctx = SimpleNamespace(
				start=start,
				end=start + timedelta(days=1),
				filters=frappe._dict(working_hours_only=0),
				query=Mock(side_effect=[[], [table]]),
			)
			with self.subTest(now=now), patch("rms.analytics.operations.now_datetime", return_value=now):
				_, rows = occupancy(ctx)
				self.assertEqual(rows[0]["working_minutes"], 0)
				self.assertEqual(rows[0]["busy_minutes"], 0)
				self.assertIsNone(rows[0]["utilization_percent"])
