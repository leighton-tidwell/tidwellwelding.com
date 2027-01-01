/** Whether the server reads the files of videos. No for now: nothing is put in line
 * and no read starts, except by hand for one file (`fileJobs.tryOne`). In a file of
 * its own, so that a test can replace it and try what reading them does. */
export const filesAreRead = (): boolean => false;
