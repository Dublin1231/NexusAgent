<#
.SYNOPSIS
  BE-310b Win32 ACL API helper (advapi32.dll).
  Provides binary-SID DACL inspection and explicit ACE removal without LSA name resolution,
  avoiding `icacls /remove:g *SID` exit 1332 (ERROR_NONE_MAPPED) on sandbox capability SIDs.
#>
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('inspect', 'remove-sids')]
    [string]$Action,

    [Parameter(Mandatory = $true)]
    [string]$Path,

    [string]$SidsJson = '[]',

    [string]$SidsCsv = '',

    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;

public static class NexusWin32Acl {
    public const int SE_FILE_OBJECT = 1;
    public const uint OWNER_SECURITY_INFORMATION = 0x00000001;
    public const uint GROUP_SECURITY_INFORMATION = 0x00000002;
    public const uint DACL_SECURITY_INFORMATION  = 0x00000004;
    public const uint PROTECTED_DACL_SECURITY_INFORMATION   = 0x80000000;
    public const uint UNPROTECTED_DACL_SECURITY_INFORMATION = 0x20000000;
    public const ushort SE_DACL_PROTECTED = 0x1000;
    public const byte INHERITED_ACE = 0x10;
    public const byte ACCESS_ALLOWED_ACE_TYPE = 0x00;
    public const byte ACCESS_DENIED_ACE_TYPE  = 0x01;
    public const byte ACCESS_ALLOWED_OBJECT_ACE_TYPE = 0x05;
    public const byte ACCESS_DENIED_OBJECT_ACE_TYPE  = 0x06;
    public const int AclSizeInformation = 2;
    public const uint ACL_REVISION = 2;
    public const int SDDL_REVISION_1 = 1;
    public const int ERROR_NONE_MAPPED = 1332;
    public const uint ACE_OBJECT_TYPE_PRESENT = 0x1;
    public const uint ACE_INHERITED_OBJECT_TYPE_PRESENT = 0x2;

    [StructLayout(LayoutKind.Sequential)]
    public struct ACL_SIZE_INFORMATION {
        public uint AceCount;
        public uint AclBytesInUse;
        public uint AclBytesFree;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct ACE_HEADER {
        public byte AceType;
        public byte AceFlags;
        public ushort AceSize;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint GetNamedSecurityInfoW(
        string pObjectName,
        int ObjectType,
        uint SecurityInfo,
        out IntPtr ppsidOwner,
        out IntPtr ppsidGroup,
        out IntPtr ppDacl,
        out IntPtr ppSacl,
        out IntPtr ppSecurityDescriptor);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern uint SetNamedSecurityInfoW(
        string pObjectName,
        int ObjectType,
        uint SecurityInfo,
        IntPtr psidOwner,
        IntPtr psidGroup,
        IntPtr pDacl,
        IntPtr pSacl);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetSecurityDescriptorControl(
        IntPtr pSecurityDescriptor,
        out ushort pControl,
        out uint lpdwRevision);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool ConvertSecurityDescriptorToStringSecurityDescriptorW(
        IntPtr SecurityDescriptor,
        uint RequestedStringSDRevision,
        uint SecurityInformation,
        out IntPtr StringSecurityDescriptor,
        out uint StringSecurityDescriptorLen);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetAclInformation(
        IntPtr pAcl,
        out ACL_SIZE_INFORMATION pAclInformation,
        uint nAclInformationLength,
        int dwAclInformationClass);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool GetAce(
        IntPtr pAcl,
        uint dwAceIndex,
        out IntPtr pAce);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool InitializeAcl(
        IntPtr pAcl,
        uint nAclLength,
        uint dwAclRevision);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool AddAce(
        IntPtr pAcl,
        uint dwAclRevision,
        uint dwStartingAceIndex,
        IntPtr pAceList,
        uint nAceListLength);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool ConvertStringSidToSidW(
        string StringSid,
        out IntPtr Sid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool ConvertSidToStringSidW(
        IntPtr Sid,
        out IntPtr StringSid);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool EqualSid(
        IntPtr pSid1,
        IntPtr pSid2);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern bool IsValidSid(
        IntPtr pSid);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool LookupAccountSidW(
        string lpSystemName,
        IntPtr Sid,
        StringBuilder Name,
        ref uint cchName,
        StringBuilder ReferencedDomainName,
        ref uint cchReferencedDomainName,
        out int peUse);

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern IntPtr LocalFree(IntPtr hMem);

    public sealed class AceEntry {
        public uint index;
        public byte aceType;
        public byte aceFlags;
        public bool isInherited;
        public uint accessMask;
        public string sid;
        public string lsaStatus;
    }

    public sealed class AclInspection {
        public string path;
        public string sddl;
        public ushort controlFlags;
        public bool isProtected;
        public string ownerSid;
        public string groupSid;
        public string currentUserSid;
        public List<AceEntry> aces;
    }

    public sealed class RemoveResult {
        public string path;
        public bool dryRun;
        public string sddlBefore;
        public string sddlAfter;
        public int removedCount;
        public List<AceEntry> removedAces;
        public List<string> skippedMappedSids;
        public AclInspection after;
    }

    private static string SidPtrToString(IntPtr pSid) {
        if (pSid == IntPtr.Zero || !IsValidSid(pSid)) return null;
        IntPtr pStr;
        if (!ConvertSidToStringSidW(pSid, out pStr)) return null;
        try {
            return Marshal.PtrToStringUni(pStr);
        } finally {
            LocalFree(pStr);
        }
    }

    public static string CheckLsaStatus(IntPtr pSid) {
        if (pSid == IntPtr.Zero || !IsValidSid(pSid)) return "invalid";
        uint cchName = 0;
        uint cchDomain = 0;
        int peUse;
        bool ok = LookupAccountSidW(null, pSid, null, ref cchName, null, ref cchDomain, out peUse);
        if (ok) return "mapped";
        int err = Marshal.GetLastWin32Error();
        if (err == 122) { // ERROR_INSUFFICIENT_BUFFER -> account exists
            return "mapped";
        }
        if (err == ERROR_NONE_MAPPED) {
            return "none_mapped";
        }
        return "error_" + err;
    }

    private static IntPtr GetAceSidPtr(IntPtr pAce, ACE_HEADER hdr, out uint accessMask) {
        accessMask = (uint)Marshal.ReadInt32(pAce, 4);
        if (hdr.AceType == ACCESS_ALLOWED_ACE_TYPE || hdr.AceType == ACCESS_DENIED_ACE_TYPE) {
            return IntPtr.Add(pAce, 8);
        }
        if (hdr.AceType == ACCESS_ALLOWED_OBJECT_ACE_TYPE || hdr.AceType == ACCESS_DENIED_OBJECT_ACE_TYPE) {
            uint flags = (uint)Marshal.ReadInt32(pAce, 8);
            int offset = 12;
            if ((flags & ACE_OBJECT_TYPE_PRESENT) != 0) offset += 16;
            if ((flags & ACE_INHERITED_OBJECT_TYPE_PRESENT) != 0) offset += 16;
            if (offset < hdr.AceSize) {
                return IntPtr.Add(pAce, offset);
            }
        }
        return IntPtr.Zero;
    }

    public static AclInspection Inspect(string targetPath) {
        IntPtr pOwner, pGroup, pDacl, pSacl, pSd;
        uint secInfo = OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
        uint err = GetNamedSecurityInfoW(targetPath, SE_FILE_OBJECT, secInfo,
            out pOwner, out pGroup, out pDacl, out pSacl, out pSd);
        if (err != 0) throw new Win32Exception((int)err);
        try {
            ushort control;
            uint rev;
            if (!GetSecurityDescriptorControl(pSd, out control, out rev)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }

            IntPtr pSddl;
            uint sddlLen;
            if (!ConvertSecurityDescriptorToStringSecurityDescriptorW(pSd, SDDL_REVISION_1, secInfo, out pSddl, out sddlLen)) {
                throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            string sddl;
            try {
                sddl = Marshal.PtrToStringUni(pSddl);
            } finally {
                LocalFree(pSddl);
            }

            var aces = new List<AceEntry>();
            if (pDacl != IntPtr.Zero) {
                ACL_SIZE_INFORMATION sizeInfo;
                if (!GetAclInformation(pDacl, out sizeInfo, (uint)Marshal.SizeOf(typeof(ACL_SIZE_INFORMATION)), AclSizeInformation)) {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                for (uint i = 0; i < sizeInfo.AceCount; i++) {
                    IntPtr pAce;
                    if (!GetAce(pDacl, i, out pAce)) {
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                    }
                    var hdr = (ACE_HEADER)Marshal.PtrToStructure(pAce, typeof(ACE_HEADER));
                    uint mask;
                    IntPtr pAceSid = GetAceSidPtr(pAce, hdr, out mask);
                    string sidStr = pAceSid != IntPtr.Zero ? SidPtrToString(pAceSid) : null;
                    string lsaStatus = pAceSid != IntPtr.Zero ? CheckLsaStatus(pAceSid) : "unsupported_ace";
                    aces.Add(new AceEntry {
                        index = i,
                        aceType = hdr.AceType,
                        aceFlags = hdr.AceFlags,
                        isInherited = (hdr.AceFlags & INHERITED_ACE) != 0,
                        accessMask = mask,
                        sid = sidStr,
                        lsaStatus = lsaStatus
                    });
                }
            }

            string currentUserSid = WindowsIdentity.GetCurrent().User != null
                ? WindowsIdentity.GetCurrent().User.Value
                : null;

            return new AclInspection {
                path = targetPath,
                sddl = sddl,
                controlFlags = control,
                isProtected = (control & SE_DACL_PROTECTED) != 0,
                ownerSid = SidPtrToString(pOwner),
                groupSid = SidPtrToString(pGroup),
                currentUserSid = currentUserSid,
                aces = aces
            };
        } finally {
            LocalFree(pSd);
        }
    }

    public static RemoveResult RemoveExplicitSids(string targetPath, string[] targetSids, bool dryRun) {
        var before = Inspect(targetPath);
        var sidPtrs = new List<IntPtr>();
        var skippedMapped = new List<string>();
        string currentUserSid = before.currentUserSid;

        try {
            foreach (var rawSid in targetSids) {
                if (string.IsNullOrWhiteSpace(rawSid)) continue;
                string s = rawSid.Trim();
                if (!string.IsNullOrEmpty(currentUserSid) && string.Equals(s, currentUserSid, StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidOperationException("Refusing to remove current user SID: " + s);
                }
                IntPtr pSid;
                if (!ConvertStringSidToSidW(s, out pSid)) {
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Invalid SID: " + s);
                }
                string lsa = CheckLsaStatus(pSid);
                if (lsa != "none_mapped") {
                    LocalFree(pSid);
                    skippedMapped.Add(s + ":" + lsa);
                    continue;
                }
                sidPtrs.Add(pSid);
            }

            if (sidPtrs.Count == 0) {
                return new RemoveResult {
                    path = targetPath,
                    dryRun = dryRun,
                    sddlBefore = before.sddl,
                    sddlAfter = before.sddl,
                    removedCount = 0,
                    removedAces = new List<AceEntry>(),
                    skippedMappedSids = skippedMapped,
                    after = before
                };
            }

            IntPtr pOwner, pGroup, pDacl, pSacl, pSd;
            uint err = GetNamedSecurityInfoW(targetPath, SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
                out pOwner, out pGroup, out pDacl, out pSacl, out pSd);
            if (err != 0) throw new Win32Exception((int)err);

            var removedAces = new List<AceEntry>();
            var keptExplicitAces = new List<byte[]>();
            bool isProtected;

            try {
                ushort control;
                uint rev;
                if (!GetSecurityDescriptorControl(pSd, out control, out rev)) {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                isProtected = (control & SE_DACL_PROTECTED) != 0;

                if (pDacl != IntPtr.Zero) {
                    ACL_SIZE_INFORMATION sizeInfo;
                    if (!GetAclInformation(pDacl, out sizeInfo, (uint)Marshal.SizeOf(typeof(ACL_SIZE_INFORMATION)), AclSizeInformation)) {
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                    }

                    for (uint i = 0; i < sizeInfo.AceCount; i++) {
                        IntPtr pAce;
                        if (!GetAce(pDacl, i, out pAce)) {
                            throw new Win32Exception(Marshal.GetLastWin32Error());
                        }
                        var hdr = (ACE_HEADER)Marshal.PtrToStructure(pAce, typeof(ACE_HEADER));
                        bool isInherited = (hdr.AceFlags & INHERITED_ACE) != 0;
                        if (isInherited) {
                            continue;
                        }

                        uint mask;
                        IntPtr pAceSid = GetAceSidPtr(pAce, hdr, out mask);
                        bool matched = false;
                        if (pAceSid != IntPtr.Zero) {
                            foreach (var tSid in sidPtrs) {
                                if (EqualSid(pAceSid, tSid)) {
                                    matched = true;
                                    break;
                                }
                            }
                        }

                        if (matched) {
                            removedAces.Add(new AceEntry {
                                index = i,
                                aceType = hdr.AceType,
                                aceFlags = hdr.AceFlags,
                                isInherited = false,
                                accessMask = mask,
                                sid = SidPtrToString(pAceSid),
                                lsaStatus = "none_mapped"
                            });
                        } else {
                            byte[] buf = new byte[hdr.AceSize];
                            Marshal.Copy(pAce, buf, 0, hdr.AceSize);
                            keptExplicitAces.Add(buf);
                        }
                    }
                }
            } finally {
                LocalFree(pSd);
            }

            if (removedAces.Count == 0 || dryRun) {
                return new RemoveResult {
                    path = targetPath,
                    dryRun = dryRun,
                    sddlBefore = before.sddl,
                    sddlAfter = before.sddl,
                    removedCount = dryRun ? removedAces.Count : 0,
                    removedAces = removedAces,
                    skippedMappedSids = skippedMapped,
                    after = before
                };
            }

            uint newAclSize = 8; // sizeof(ACL)
            foreach (var b in keptExplicitAces) newAclSize += (uint)b.Length;
            newAclSize = (newAclSize + 3u) & ~3u;

            IntPtr pNewAcl = Marshal.AllocHGlobal((int)newAclSize);
            try {
                if (!InitializeAcl(pNewAcl, newAclSize, ACL_REVISION)) {
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                foreach (var aceBytes in keptExplicitAces) {
                    IntPtr pTmp = Marshal.AllocHGlobal(aceBytes.Length);
                    try {
                        Marshal.Copy(aceBytes, 0, pTmp, aceBytes.Length);
                        if (!AddAce(pNewAcl, ACL_REVISION, 0xFFFFFFFFu, pTmp, (uint)aceBytes.Length)) {
                            throw new Win32Exception(Marshal.GetLastWin32Error());
                        }
                    } finally {
                        Marshal.FreeHGlobal(pTmp);
                    }
                }

                uint writeSecInfo = DACL_SECURITY_INFORMATION |
                    (isProtected ? PROTECTED_DACL_SECURITY_INFORMATION : UNPROTECTED_DACL_SECURITY_INFORMATION);
                uint setErr = SetNamedSecurityInfoW(targetPath, SE_FILE_OBJECT, writeSecInfo,
                    IntPtr.Zero, IntPtr.Zero, pNewAcl, IntPtr.Zero);
                if (setErr != 0) throw new Win32Exception((int)setErr);
            } finally {
                Marshal.FreeHGlobal(pNewAcl);
            }

            var after = Inspect(targetPath);
            return new RemoveResult {
                path = targetPath,
                dryRun = false,
                sddlBefore = before.sddl,
                sddlAfter = after.sddl,
                removedCount = removedAces.Count,
                removedAces = removedAces,
                skippedMappedSids = skippedMapped,
                after = after
            };
        } finally {
            foreach (var p in sidPtrs) LocalFree(p);
        }
    }
}
'@

$fullPath = [System.IO.Path]::GetFullPath($Path)
if (-not (Test-Path -LiteralPath $fullPath)) {
    throw "Target path does not exist: $fullPath"
}

if ($Action -eq 'inspect') {
    $res = [NexusWin32Acl]::Inspect($fullPath)
    $res | ConvertTo-Json -Depth 6 -Compress
} elseif ($Action -eq 'remove-sids') {
    [string[]]$sidList = @()
    if (-not [string]::IsNullOrWhiteSpace($SidsCsv)) {
        $sidList = @($SidsCsv.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    } else {
        $parsed = $SidsJson | ConvertFrom-Json
        if ($null -ne $parsed) {
            if ($parsed -is [System.Array]) {
                $sidList = @($parsed | ForEach-Object { [string]$_ })
            } elseif (-not [string]::IsNullOrWhiteSpace([string]$parsed)) {
                $sidList = @([string]$parsed)
            }
        }
    }
    $res = [NexusWin32Acl]::RemoveExplicitSids($fullPath, $sidList, [bool]$DryRun)
    $res | ConvertTo-Json -Depth 6 -Compress
}
