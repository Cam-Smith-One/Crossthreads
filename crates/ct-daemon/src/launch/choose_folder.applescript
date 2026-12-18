activate
try
    return POSIX path of (choose folder with prompt "Choose a Crossthreads project folder")
on error number -128
    return ""
end try
