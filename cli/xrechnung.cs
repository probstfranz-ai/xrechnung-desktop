// xrechnung.exe – Starter für die Kommandozeile des XRechnung Viewers.
//
// Das Hauptprogramm ist ein Fensterprogramm; Windows gibt dessen Ausgabe nicht an die
// Eingabeaufforderung weiter und wartet nicht auf sein Ende. Dieser kleine Starter ist
// ein echtes Konsolenprogramm: Er ruft das Hauptprogramm mit --cli auf, reicht dessen
// Ausgabe durch und gibt dessen Rückgabewert zurück.
//
// Übersetzen: node scripts/build-cli.js (nutzt den C#-Compiler von .NET Framework 4, der
// zu Windows gehört; das fertige Programm braucht ebenfalls nur .NET Framework 4).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

static class Starter
{
	const string AppExe = "XRechnung Viewer.exe";

	[DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
	static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);

	static int Main(string[] args)
	{
		string dir = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);

		// Vom Installationsprogramm benutzt: Ordner des Starters in den Suchpfad (PATH) ein- oder austragen.
		if (args.Length > 0 && (args[0] == "--pfad-eintragen" || args[0] == "--pfad-entfernen"))
		{
			try
			{
				EditPath(dir, args[0] == "--pfad-eintragen", args.Length > 1 && args[1] == "alle");
				return 0;
			}
			catch (Exception e)
			{
				Console.Error.WriteLine("Fehler: Der Suchpfad konnte nicht geändert werden (" + e.Message + ").");
				return 2;
			}
		}

		try
		{
			Console.OutputEncoding = new UTF8Encoding(false);
		}
		catch (Exception) { }

		// Installiert liegt der Starter in <Programmordner>\resources\cli.
		string app = Path.GetFullPath(Path.Combine(dir, "..", "..", AppExe));
		if (!File.Exists(app))
		{
			Console.Error.WriteLine("Fehler: " + AppExe + " wurde nicht gefunden (erwartet: " + app + ").");
			return 2;
		}

		// xrechnung gui [Datei]: Fenster öffnen, nicht warten.
		if (args.Length > 0 && args[0].ToLowerInvariant() == "gui")
		{
			ProcessStartInfo g = new ProcessStartInfo(app);
			g.UseShellExecute = false;
			if (args.Length > 1)
			{
				g.Arguments = "\"" + Path.GetFullPath(args[1]) + "\"";
			}
			Process.Start(g);
			return 0;
		}

		ProcessStartInfo psi = new ProcessStartInfo(app, "--cli");
		psi.UseShellExecute = false;
		psi.CreateNoWindow = true;
		psi.RedirectStandardOutput = true;
		psi.RedirectStandardError = true;
		psi.StandardOutputEncoding = new UTF8Encoding(false);
		psi.StandardErrorEncoding = new UTF8Encoding(false);
		// Die Argumente gehen über eine Umgebungsvariable, damit das Hauptprogramm
		// (Chromium) sie nicht als eigene Schalter deutet.
		psi.EnvironmentVariables["XRECHNUNG_ARGS"] = string.Join("\u001f", args);
		psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");

		using (Process p = new Process())
		{
			p.StartInfo = psi;
			bool started = false;
			p.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
			{
				if (e.Data == null)
				{
					return;
				}
				// Chromium schreibt beim Start eine Leerzeile; führende Leerzeilen entfallen.
				if (!started && e.Data.Length == 0)
				{
					return;
				}
				started = true;
				// Zeilen mit dem Kennzeichen \u0001 sind Fehlermeldungen.
				if (e.Data.Length > 0 && e.Data[0] == '\u0001')
				{
					Console.Error.WriteLine(e.Data.Substring(1));
				}
				else
				{
					Console.Out.WriteLine(e.Data);
				}
			};
			// Die Fehlerausgabe des Hauptprogramms enthält nur interne Meldungen von Chromium.
			p.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { };
			p.Start();
			p.BeginOutputReadLine();
			p.BeginErrorReadLine();
			p.WaitForExit();
			Console.Out.Flush();
			return p.ExitCode;
		}
	}

	static string Norm(string s)
	{
		return s.Trim().Trim('"').TrimEnd('\\').ToLowerInvariant();
	}

	// Ändert nur den eigenen Eintrag; alle anderen Einträge und die Art des Werts bleiben, wie sie sind.
	static void EditPath(string dir, bool add, bool machine)
	{
		RegistryKey key = machine
			? Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Session Manager\Environment", true)
			: Registry.CurrentUser.CreateSubKey("Environment");
		if (key == null)
		{
			throw new InvalidOperationException("Schlüssel nicht gefunden");
		}
		using (key)
		{
			object raw = key.GetValue("Path", null, RegistryValueOptions.DoNotExpandEnvironmentNames);
			string old = raw == null ? "" : raw.ToString();
			RegistryValueKind kind = raw == null ? RegistryValueKind.ExpandString : key.GetValueKind("Path");
			List<string> parts = new List<string>();
			bool present = false;
			foreach (string part in old.Split(';'))
			{
				if (part.Trim().Length == 0)
				{
					continue;
				}
				if (Norm(part) == Norm(dir))
				{
					present = true;
					if (!add)
					{
						continue;
					}
				}
				parts.Add(part);
			}
			if (add && !present)
			{
				parts.Add(dir);
			}
			if (add == present)
			{
				return; // nichts zu tun
			}
			key.SetValue("Path", string.Join(";", parts.ToArray()), kind);
		}
		UIntPtr res;
		SendMessageTimeout(new IntPtr(0xffff), 0x001A, UIntPtr.Zero, "Environment", 0x0002, 3000, out res);
	}
}
