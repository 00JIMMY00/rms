import click


@click.command("rms-print-worker")
def print_worker():
	"""Start the dedicated Frappe worker with thermal rendering libraries loaded."""
	from importlib import import_module

	from frappe.utils.background_jobs import start_worker

	# RQ forks once per job. Import the libraries once in the parent, but create
	# each receipt, PDF document and printer connection inside the job process.
	for module in ("weasyprint", "pypdfium2", "rms.print_queue"):
		import_module(module)
	start_worker(queue="rms_print")


@click.command("rms-checkout-worker")
def checkout_worker():
	"""Start the retail invoice worker below the thermal worker's CPU priority."""
	import os

	from frappe.utils.background_jobs import start_worker

	from rms.checkout_queue import QUEUE

	# Frappe applies its normal background-worker niceness to both processes.
	os.nice(5)
	start_worker(queue=QUEUE)


commands = [print_worker, checkout_worker]
