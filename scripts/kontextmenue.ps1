# Testhilfe: liest das klassische Kontextmenü einer Datei aus, samt Untermenü „Öffnen mit“.
# Aufruf: powershell -STA -File scripts\kontextmenue.ps1 C:\pfad\datei.xml
param([Parameter(Mandatory = $true)][string]$Datei)

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class KontextMenue
{
	[ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	interface IShellItem
	{
		[PreserveSig] int BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
	}

	[ComImport, Guid("BCFCE0A0-EC17-11d0-8D10-00A0C90F2719"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
	interface IContextMenu3
	{
		[PreserveSig] int QueryContextMenu(IntPtr hmenu, uint indexMenu, uint idCmdFirst, uint idCmdLast, uint uFlags);
		[PreserveSig] int InvokeCommand(IntPtr pici);
		[PreserveSig] int GetCommandString(UIntPtr idCmd, uint uType, IntPtr pReserved, IntPtr pszName, uint cchMax);
		[PreserveSig] int HandleMenuMsg(uint uMsg, IntPtr wParam, IntPtr lParam);
		[PreserveSig] int HandleMenuMsg2(uint uMsg, IntPtr wParam, IntPtr lParam, out IntPtr plResult);
	}

	[DllImport("shell32.dll", CharSet = CharSet.Unicode)]
	static extern int SHCreateItemFromParsingName(string path, IntPtr pbc, ref Guid riid, out IShellItem item);
	[DllImport("user32.dll")] static extern IntPtr CreatePopupMenu();
	[DllImport("user32.dll")] static extern bool DestroyMenu(IntPtr h);
	[DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr h);
	[DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr h, int pos);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuString(IntPtr h, uint item, StringBuilder sb, int max, uint flags);

	public static string[] Lesen(string path)
	{
		List<string> o = new List<string>();
		Guid iidItem = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
		Guid bhid = new Guid("3981e225-f559-11d3-8e3a-00c04f6837d5"); // BHID_SFUIObject
		Guid iidCm = new Guid("000214e4-0000-0000-c000-000000000046"); // IContextMenu
		IShellItem item;
		int hr = SHCreateItemFromParsingName(path, IntPtr.Zero, ref iidItem, out item);
		if (hr != 0) { o.Add("Fehler SHCreateItem 0x" + hr.ToString("X")); return o.ToArray(); }
		object obj;
		hr = item.BindToHandler(IntPtr.Zero, ref bhid, ref iidCm, out obj);
		if (hr != 0) { o.Add("Fehler BindToHandler 0x" + hr.ToString("X")); return o.ToArray(); }
		IContextMenu3 cm = (IContextMenu3)obj;
		IntPtr menu = CreatePopupMenu();
		cm.QueryContextMenu(menu, 0, 1, 0x7FFF, 0x100 /* CMF_EXTENDEDVERBS */);
		int n = GetMenuItemCount(menu);
		for (int i = 0; i < n; i++)
		{
			StringBuilder sb = new StringBuilder(260);
			GetMenuString(menu, (uint)i, sb, 260, 0x400);
			if (sb.Length == 0) { continue; }
			o.Add(sb.ToString());
			IntPtr sub = GetSubMenu(menu, i);
			if (sub != IntPtr.Zero)
			{
				IntPtr res;
				cm.HandleMenuMsg2(0x0117 /* WM_INITMENUPOPUP */, sub, new IntPtr(i), out res);
				int m = GetMenuItemCount(sub);
				for (int k = 0; k < m; k++)
				{
					StringBuilder s2 = new StringBuilder(260);
					GetMenuString(sub, (uint)k, s2, 260, 0x400);
					o.Add("      > " + (s2.Length == 0 ? "(ohne Text)" : s2.ToString()));
				}
			}
		}
		DestroyMenu(menu);
		return o.ToArray();
	}
}
'@

[KontextMenue]::Lesen((Resolve-Path $Datei).Path)
