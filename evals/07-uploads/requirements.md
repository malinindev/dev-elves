# The queue of uploads

A person drops files on the page; they upload one after another in the background.

## Requirements

- **R1.** Files start in the order they were added. This does not hold for a file that is tried again.
- **R2.** At most 3 files upload at the same time.
- **R3.** A file over 100 MB, or an empty one, is refused when it is added, with the reason. The others of the same drop are added.
- **R4.** An upload that fails is tried again after 1, 2 and 4 seconds. After the fourth failure the file is marked as failed.
- **R5.** A failure that another try cannot mend (the server refuses the file) is not tried again.
- **R6.** A failed file can be tried again by hand. It goes to the end of the queue and has four tries again.
- **R7.** A file can be cancelled while it waits, while it uploads and between two tries. It does not upload after that.
- **R8.** Pausing lets the uploads that run end, and starts no other. Continuing goes on with the queue.
- **R9.** The progress of the whole queue is the uploaded part of the size of all files that are not cancelled or failed.
- **R10.** When every file is uploaded, failed or cancelled, the page is told once, with the number of each.

## Acceptance examples

- **AE1.** Five files are dropped: three start. When one ends, the fourth starts.
- **AE2.** The server is away for 2 seconds: the upload is tried again after 1 second and after 2 more, and goes through.
